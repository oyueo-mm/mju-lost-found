import { renderToReadableStream } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const requireReadyUser = vi.fn();
const officerScope = vi.fn();
const findUnique = vi.fn();

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));
vi.mock("@/lib/auth/session", () => ({ requireReadyUser }));
vi.mock("@/lib/institution/service", () => ({ officerScope }));
vi.mock("@/lib/db/prisma", () => ({ prisma: { foundPost: { findUnique } } }));
vi.mock("@/components/items/PrintLabelButton", () => ({ PrintLabelButton: () => null }));

const CustodyLabelPage = (await import("./page")).default;

const officer = { platform: false, organizationId: 3, institution: "학생지원팀", campus: "인문캠퍼스", facility: "", permissions: ["items.custody"] };
const post = {
  id: 42,
  category: "지갑",
  categoryCode: "wallet",
  subcategory: null,
  campus: "인문캠퍼스",
  foundAt: null,
  foundDate: new Date("2026-12-10T00:00:00Z"),
  createdAt: new Date("2026-12-10T03:00:00Z"),
  custody: { state: "REPORTED", place: "보관함 3", confirmedAt: "2026-12-11T01:00:00.000Z", confirmedBy: 9, institution: "학생지원팀" },
  removedAt: null,
  custodyOrganizationId: 3,
  custodyOrganization: { name: "학생지원팀" },
};

async function render(id: string) {
  const element = await CustodyLabelPage({ params: Promise.resolve({ id }) });
  const stream = await renderToReadableStream(element);
  await stream.allReady;
  return new Response(stream).text();
}

beforeEach(() => {
  vi.clearAllMocks();
  requireReadyUser.mockResolvedValue({ id: 5 });
  officerScope.mockResolvedValue(officer);
  findUnique.mockResolvedValue(post);
});

describe("CustodyLabelPage", () => {
  it("renders the label for an item the officer's institution holds", async () => {
    const html = await render("42");
    expect(html).toContain("#42");
    expect(html).toContain("보관함 3");
    expect(html).toContain("2026-12-11");
    expect(html).toContain("data:image/svg+xml;base64,");
    expect(requireReadyUser).toHaveBeenCalledWith("write", "/items/42/label");
    // The query never asks for free-text fields.
    const select = findUnique.mock.calls[0][0].select;
    expect(select).not.toHaveProperty("title");
    expect(select).not.toHaveProperty("description");
    expect(select).not.toHaveProperty("location");
  });

  it("hides items held by another institution, unconfirmed or removed items, and non-officers", async () => {
    findUnique.mockResolvedValueOnce({ ...post, custodyOrganizationId: 4 });
    await expect(render("42")).rejects.toThrow("NOT_FOUND");
    findUnique.mockResolvedValueOnce({ ...post, custodyOrganizationId: null, custodyOrganization: null });
    await expect(render("42")).rejects.toThrow("NOT_FOUND");
    findUnique.mockResolvedValueOnce({ ...post, removedAt: new Date() });
    await expect(render("42")).rejects.toThrow("NOT_FOUND");
    findUnique.mockResolvedValueOnce(null);
    await expect(render("42")).rejects.toThrow("NOT_FOUND");
    officerScope.mockResolvedValueOnce(null);
    await expect(render("42")).rejects.toThrow("NOT_FOUND");
  });

  it("lets a full administrator print any institution's item", async () => {
    officerScope.mockResolvedValue({ ...officer, platform: true, organizationId: null });
    findUnique.mockResolvedValue({ ...post, custodyOrganizationId: 4 });
    expect(await render("42")).toContain("#42");
  });

  it("rejects malformed ids before touching the session or database", async () => {
    await expect(render("4a")).rejects.toThrow("NOT_FOUND");
    await expect(render("0123456789")).rejects.toThrow("NOT_FOUND");
    expect(requireReadyUser).not.toHaveBeenCalled();
    expect(findUnique).not.toHaveBeenCalled();
  });
});
