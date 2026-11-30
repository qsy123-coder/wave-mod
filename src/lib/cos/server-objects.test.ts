import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { cosObjectKeyFromPublicUrl } from "@/lib/cos/server-objects";

const BUCKET = "wave-mod-preview-1327973389";
const REGION = "ap-guangzhou";

describe("cosObjectKeyFromPublicUrl", () => {
  it("从本站 COS 地址取出对象键", () => {
    expect(
      cosObjectKeyFromPublicUrl(
        `https://${BUCKET}.cos.${REGION}.myqcloud.com/troubleshooting/q12/abc/image.webp`,
        BUCKET,
        REGION,
      ),
    ).toBe("troubleshooting/q12/abc/image.webp");
  });

  it("忽略渲染层拼的 imageMogr2 查询串", () => {
    expect(
      cosObjectKeyFromPublicUrl(
        `https://${BUCKET}.cos.${REGION}.myqcloud.com/troubleshooting/q1/a.png?imageMogr2/thumbnail/320x`,
        BUCKET,
        REGION,
      ),
    ).toBe("troubleshooting/q1/a.png");
  });

  it("别的域名一律拒绝（防止被当成任意地址删除器）", () => {
    expect(
      cosObjectKeyFromPublicUrl("https://evil.example.com/troubleshooting/a.png", BUCKET, REGION),
    ).toBeNull();
    expect(cosObjectKeyFromPublicUrl("not a url", BUCKET, REGION)).toBeNull();
  });

  it("空 URL 返回 null", () => {
    expect(cosObjectKeyFromPublicUrl("", BUCKET, REGION)).toBeNull();
  });
});
