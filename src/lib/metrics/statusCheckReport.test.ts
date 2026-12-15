import { describe, expect, it } from "vitest";

import { statusCheckPosts, statusCheckReportOf } from "./statusCheckReport";

const day = 24 * 60 * 60 * 1000;
const now = Date.parse("2026-12-16T00:00:00Z");
const at = (daysAgo: number) => new Date(now - daysAgo * day);

describe("상태 확인 알림 집계", () => {
  it("counts done within 7 days only for notifications at least 7 days old", () => {
    const notices = [
      { relatedType: "lost_post_check_14", relatedId: 1, createdAt: at(10) }, // done 3 days after -> counted
      { relatedType: "found_post_check_30", relatedId: 2, createdAt: at(10) }, // done 8 days after -> not within
      { relatedType: "lost_post_check_30", relatedId: 3, createdAt: at(9) }, // never done
      { relatedType: "lost_post_check_14", relatedId: 4, createdAt: at(2) }, // too young: sent only
      { relatedType: "lost_post", relatedId: 5, createdAt: at(10) }, // not a status check
    ];
    const changes = [
      { postType: "lost", postId: 1, createdAt: at(7) },
      { postType: "found", postId: 2, createdAt: at(2) },
      { postType: "lost", postId: 1, createdAt: at(11) }, // before the notification
      { postType: "found", postId: 1, createdAt: at(9) }, // other board, same id
      { postType: "lost", postId: 4, createdAt: at(1) },
    ];
    expect(statusCheckReportOf(notices, changes, now)).toEqual({ sent: 4, matured: 3, doneWithin: 1 });
    expect(statusCheckPosts(notices)).toEqual({ lost: [1, 3, 4], found: [2] });
  });
});
