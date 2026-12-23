# MJU Find 세션 격리 시스템 호출 필터(고정본, Setup script가 /opt/mju/mju-seccomp.py로 설치). 사용: python3 -I -S mju-seccomp.py <프로그램> [인자…]
# mju-sandbox.sh가 격리 안 명령을 이 필터 아래에서 실행한다. 필터는 자식 프로세스에 그대로 물려지고 풀 수 없다(no_new_privs).
#
# 막는 것(2026-12-17 재검증 비차단 권고, 실측):
#   AF_VSOCK socket()   네트워크 이름공간은 vsock을 나누지 않는다. 격리 안에서도 호스트(CID 2)에 연결 시도가 바깥과 똑같이
#                       닿았다(ECONNRESET). 호스트 쪽 서비스에 닿지 못하게 EAFNOSUPPORT로 거부한다.
#   io_uring_*          IORING_OP_SOCKET으로 socket() 필터를 피할 수 있어 ENOSYS(라이브러리는 일반 시스템 호출로 돌아간다).
#   다른 아키텍처·x32   32비트 호출 규약(socketcall 등)으로 필터를 피하지 못하게 프로세스를 끝낸다 / ENOSYS.
# 지원 아키텍처가 아니거나 필터를 설치하지 못하면 실행하지 않는다(실패 닫힘, 종료 코드 125).
import ctypes
import errno
import os
import platform
import struct
import sys

ARCH = {
    # machine: (AUDIT_ARCH, socket, io_uring_setup, io_uring_enter, io_uring_register, x32 비트)
    "x86_64": (0xC000003E, 41, 425, 426, 427, 0x40000000),
    "aarch64": (0xC00000B7, 198, 425, 426, 427, None),
}
AF_VSOCK = 40
RET_ALLOW = 0x7FFF0000
RET_KILL = 0x80000000
RET_ERRNO = 0x00050000


def fail(msg):
    sys.stderr.write("MJU-SANDBOX: " + msg + "\n")
    sys.exit(125)


def program(machine):
    arch, sock, ur_setup, ur_enter, ur_reg, x32 = ARCH[machine]
    LD, JEQ, JGE, RET = 0x20, 0x15, 0x35, 0x06
    out = []  # (code, jt, jf, k) — jt/jf는 이름표(아래에서 상대 거리로 바꾼다)

    def ins(code, k, jt=0, jf=0):
        out.append([code, jt, jf, k])

    ins(LD, 4)                                   # arch
    ins(JEQ, arch, 0, "kill")
    ins(LD, 0)                                   # nr
    if x32 is not None:
        ins(JGE, x32, "enosys", 0)
    ins(JEQ, sock, "sock", 0)
    for nr in (ur_setup, ur_enter, ur_reg):
        ins(JEQ, nr, "enosys", 0)
    ins(RET, RET_ALLOW)
    labels = {"sock": len(out)}
    ins(LD, 16)                                  # args[0] 하위 32비트(리틀 엔디언)
    ins(JEQ, AF_VSOCK, "eafnosupport", 0)
    ins(RET, RET_ALLOW)
    labels["eafnosupport"] = len(out); ins(RET, RET_ERRNO | errno.EAFNOSUPPORT)
    labels["enosys"] = len(out); ins(RET, RET_ERRNO | errno.ENOSYS)
    labels["kill"] = len(out); ins(RET, RET_KILL)
    raw = b""
    for i, (code, jt, jf, k) in enumerate(out):
        jt = labels[jt] - i - 1 if isinstance(jt, str) else jt
        jf = labels[jf] - i - 1 if isinstance(jf, str) else jf
        raw += struct.pack("HBBI", code, jt, jf, k)
    return raw, len(out)


def main():
    if len(sys.argv) < 2:
        fail("필터 아래에서 실행할 프로그램이 없다")
    machine = platform.machine()
    if machine not in ARCH:
        fail("시스템 호출 필터가 지원하지 않는 아키텍처: " + machine)
    raw, n = program(machine)
    buf = ctypes.create_string_buffer(raw, len(raw))

    class Prog(ctypes.Structure):
        _fields_ = [("len", ctypes.c_ushort), ("filter", ctypes.c_void_p)]

    prog = Prog(n, ctypes.cast(buf, ctypes.c_void_p))
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.prctl(38, 1, 0, 0, 0) != 0:                       # PR_SET_NO_NEW_PRIVS
        fail("no_new_privs를 켜지 못했다")
    if libc.prctl(22, 2, ctypes.byref(prog), 0, 0) != 0:       # PR_SET_SECCOMP, SECCOMP_MODE_FILTER
        fail("시스템 호출 필터를 설치하지 못했다(errno %d)" % ctypes.get_errno())
    os.environ["MJU_SECCOMP"] = "1"
    try:
        os.execv(sys.argv[1], sys.argv[1:])
    except OSError as e:
        fail("%s 실행 실패: %s" % (sys.argv[1], e.strerror))


main()
