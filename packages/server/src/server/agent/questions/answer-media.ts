import { constants as fsConstants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import {
  isAllowedQuestionAnswerImageMime,
  QUESTION_ANSWER_MAX_ATTACHMENT_BYTES,
  QUESTION_ANSWER_MAX_ATTACHMENTS,
  QuestionAnswerUploadIdSchema,
  type QuestionAnswerMedia,
  type QuestionAnswerUpload,
} from "@getpaseo/protocol/agent-questions";
import { PreviewError } from "../../previews/store.js";
import type { PreviewsService } from "../../previews/service.js";
import { QuestionError } from "./model.js";

function errorCode(error: unknown): string | undefined {
  return error && typeof error === "object" && "code" in error
    ? String((error as { code: unknown }).code)
    : undefined;
}

/** A path that does not exist: the owner's upload is gone or was never there. */
function isMissingFile(error: unknown): boolean {
  const code = errorCode(error);
  return code === "ENOENT" || code === "ENOTDIR";
}

function isLinkRefusal(error: unknown): boolean {
  return errorCode(error) === "ELOOP";
}
const MAX_TOTAL_ANSWER_MEDIA_BYTES = 50 * 1024 * 1024;

function isSafeFileName(fileName: string): boolean {
  return (
    fileName.length > 0 &&
    fileName.length <= 500 &&
    fileName !== "." &&
    fileName !== ".." &&
    basename(fileName) === fileName &&
    !fileName.includes("\\") &&
    !fileName.includes("/") &&
    !fileName.includes("\0")
  );
}

function isContained(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel.length > 0 && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

async function readExactBytes(
  handle: Awaited<ReturnType<typeof open>>,
  expectedSize: number,
): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(expectedSize + 1);
  let totalRead = 0;
  while (totalRead < buffer.length) {
    const { bytesRead } = await handle.read(buffer, totalRead, buffer.length - totalRead, null);
    if (bytesRead === 0) break;
    totalRead += bytesRead;
  }
  if (totalRead !== expectedSize) {
    throw new QuestionError("invalid", "Uploaded image changed during capture.");
  }
  return buffer.subarray(0, expectedSize);
}

async function readContainedUploadBytes(
  uploadRoot: string,
  upload: QuestionAnswerUpload,
): Promise<Buffer> {
  if (
    !QuestionAnswerUploadIdSchema.safeParse(upload.id).success ||
    !isSafeFileName(upload.fileName)
  ) {
    throw new QuestionError("invalid", "Invalid uploaded image reference.");
  }
  if (!isAllowedQuestionAnswerImageMime(upload.mimeType)) {
    throw new QuestionError(
      "invalid",
      "Only PNG, JPEG, GIF, WebP, and AVIF images can be attached to question answers.",
    );
  }
  if (
    !Number.isInteger(upload.size) ||
    upload.size <= 0 ||
    upload.size > QUESTION_ANSWER_MAX_ATTACHMENT_BYTES
  ) {
    throw new QuestionError("invalid", "Question answer images must be between 1 byte and 25 MB.");
  }

  // Links are refused outright, even ones that stay inside the upload folder.
  const linked = await Promise.all(
    [join(uploadRoot, upload.id), join(uploadRoot, upload.id, upload.fileName)].map((entry) =>
      lstat(entry).then(
        (stat) => stat.isSymbolicLink(),
        () => false,
      ),
    ),
  );
  if (linked.some(Boolean)) {
    throw new QuestionError("invalid", "Uploaded image references a link, which is not accepted.");
  }

  let uploadDir: string;
  let source: string;
  try {
    uploadDir = await realpath(join(uploadRoot, upload.id));
    source = await realpath(join(uploadDir, upload.fileName));
  } catch (error) {
    if (isMissingFile(error))
      throw new QuestionError("invalid", "Uploaded image could not be found.");
    throw error;
  }

  if (!isContained(uploadRoot, uploadDir) || !isContained(uploadDir, source)) {
    throw new QuestionError("invalid", "Uploaded image reference escapes the upload directory.");
  }

  const flags =
    process.platform === "win32"
      ? fsConstants.O_RDONLY
      : fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW;
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(source, flags);
  } catch (error) {
    // O_NOFOLLOW refuses a link that appeared after the checks above.
    if (isMissingFile(error) || isLinkRefusal(error))
      throw new QuestionError("invalid", "Uploaded image could not be opened.");
    throw error;
  }

  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size !== upload.size) {
      throw new QuestionError("invalid", "Uploaded image size does not match its metadata.");
    }
    return await readExactBytes(handle, upload.size);
  } finally {
    await handle.close();
  }
}

/**
 * Validates and freezes owner-uploaded images from `${uploadsHome}/uploads` into private
 * `question-media` storage. Rolls back all newly frozen directories if any upload fails.
 */
export async function freezeUploadedAnswerMedia(
  uploads: readonly QuestionAnswerUpload[],
  uploadsHome: string,
  previews: Pick<PreviewsService, "freezeQuestionAnswerImage" | "removeQuestionMedia">,
): Promise<{ media: QuestionAnswerMedia[]; newlyFrozenIds: string[] }> {
  if (uploads.length > QUESTION_ANSWER_MAX_ATTACHMENTS) {
    throw new QuestionError(
      "invalid",
      `Attach at most ${QUESTION_ANSWER_MAX_ATTACHMENTS} images per answer.`,
    );
  }
  const seen = new Set<string>();
  let totalBytes = 0;
  for (const upload of uploads) {
    if (seen.has(upload.id)) {
      throw new QuestionError("invalid", "Duplicate image attachment IDs are not allowed.");
    }
    if (
      !Number.isInteger(upload.size) ||
      upload.size <= 0 ||
      upload.size > QUESTION_ANSWER_MAX_ATTACHMENT_BYTES
    ) {
      throw new QuestionError(
        "invalid",
        "Question answer images must be between 1 byte and 25 MB.",
      );
    }
    seen.add(upload.id);
    totalBytes += upload.size;
    if (totalBytes > MAX_TOTAL_ANSWER_MEDIA_BYTES) {
      throw new QuestionError("invalid", "Attached answer images exceed 50 MB total.");
    }
  }

  let uploadRoot: string;
  try {
    uploadRoot = await realpath(join(uploadsHome, "uploads"));
  } catch (error) {
    if (isMissingFile(error))
      throw new QuestionError("invalid", "Uploaded image could not be found.");
    throw error;
  }

  const media: QuestionAnswerMedia[] = [];
  const newlyFrozenIds: string[] = [];
  try {
    for (const upload of uploads) {
      const bytes = await readContainedUploadBytes(uploadRoot, upload);
      const saved = await previews.freezeQuestionAnswerImage(
        bytes,
        upload.mimeType,
        upload.fileName,
      );
      newlyFrozenIds.push(saved.id);
      media.push({
        id: saved.id,
        attachmentId: upload.id,
        fileName: upload.fileName,
        mimeType: saved.mimeType,
        size: saved.size,
      });
    }
    return { media, newlyFrozenIds };
  } catch (error) {
    await Promise.all(
      newlyFrozenIds.map((id) => previews.removeQuestionMedia(id).catch(() => undefined)),
    );
    if (error instanceof PreviewError) {
      throw new QuestionError("invalid", error.message);
    }
    throw error;
  }
}
