import { describe, expect, it } from "vitest";

import { buildCustodyLabel, custodyLabelUrl, type CustodyLabelSource } from "./custodyLabel";

const base: CustodyLabelSource & { title: string; description: string; location: string } = {
  id: 123,
  title: "홍길동 학생증 주웠어요",
  description: "설명칸-비공개-표식 연락 주세요",
  location: "김철수 교수 연구실 앞",
  category: "카드",
  categoryCode: "card_id",
  subcategory: null,
  campus: "인문캠퍼스",
  foundAt: new Date("2026-12-09T16:30:00Z"), // 2026-12-10 01:30 KST
  foundDate: null,
  createdAt: new Date("2026-12-10T02:00:00Z"),
  custody: { state: "REPORTED", place: "학생지원팀 보관함 3", confirmedAt: "2026-12-10T15:30:00.000Z", confirmedBy: 7, institution: "학생지원팀" },
  custodyOrganization: { name: "학생지원팀" },
};

describe("buildCustodyLabel", () => {
  it("carries only fixed, non-personal fields", () => {
    const label = buildCustodyLabel(base);
    expect(label).toEqual({
      number: "#123",
      category: "카드",
      campus: "인문캠퍼스",
      foundOn: "2026-12-10",
      receivedOn: "2026-12-11",
      institution: "학생지원팀",
      place: "학생지원팀 보관함 3",
      url: "https://mju-find.vercel.app/post/123?type=found",
    });
    const text = JSON.stringify(label);
    for (const leak of ["홍길동", "설명칸-비공개-표식", "김철수", "confirmedBy"]) expect(text).not.toContain(leak);
  });

  it("never prints a free-text category; unknown values become 기타", () => {
    expect(buildCustodyLabel({ ...base, category: "홍길동 지갑", categoryCode: null }).category).toBe("기타");
    expect(buildCustodyLabel({ ...base, category: "지갑", categoryCode: null }).category).toBe("지갑");
  });

  it("adds the subcategory label only when it belongs to the category", () => {
    expect(buildCustodyLabel({ ...base, category: "휴대폰", categoryCode: "phone", subcategory: "phone.samsung" }).category).toBe("휴대폰 · 삼성");
    expect(buildCustodyLabel({ ...base, category: "휴대폰", categoryCode: "phone", subcategory: "wallet.card_wallet" }).category).toBe("휴대폰");
  });

  it("prefers the date-only column and tolerates missing custody", () => {
    const label = buildCustodyLabel({ ...base, foundDate: new Date("2026-12-08T00:00:00Z"), custody: null, custodyOrganization: null });
    expect(label.foundOn).toBe("2026-12-08");
    expect(label.receivedOn).toBeNull();
    expect(label.institution).toBeNull();
    expect(label.place).toBeNull();
    expect(buildCustodyLabel({ ...base, foundAt: null, foundDate: null }).foundOn).toBeNull();
  });

  it("always points the QR at Production", () => {
    expect(custodyLabelUrl(5)).toBe("https://mju-find.vercel.app/post/5?type=found");
  });
});
