import { recovery } from "./recovery";
import { buildPost, parsePostId } from "pubky-social-specs";
import { digest, DraftConflictError } from "./draft-state";
import { normalizeKey } from "./network";
import type { Store } from "./store";
export const POST_CAPABILITIES = "/pub/social/v1/posts/:rw";
export interface PostDraft {
  owner: string;
  id: string;
  path: `/pub/${string}`;
  content: string;
  state: "draft" | "publishing" | "published";
  revision: string;
  createdAt: number;
}
export function postRevision(post: Pick<PostDraft, "owner" | "id" | "path" | "content">) {
  return digest({ owner: post.owner, id: post.id, path: post.path, content: post.content });
}
export function validatePostContent(content: string, publish = false) {
  if (
    typeof content !== "string" ||
    [...content].length > 2000 ||
    /[\x00-\x09\x0b-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/u.test(content)
  )
    throw new Error("Use up to 2000 characters without control characters");
  if (publish && !content.trim()) throw new Error("Write a message before publishing");
}
export function postPlan(post: PostDraft) {
  const owner = normalizeKey(post.owner);
  parsePostId(post.id);
  validatePostContent(post.content, true);
  if (
    post.path !== `/pub/social/v1/posts/${post.id}/${post.id}.json` ||
    postRevision(post) !== post.revision
  )
    throw new Error("Invalid saved post identity or revision");
  const built = buildPost(owner, { content: post.content });
  return {
    owner,
    id: post.id,
    path: post.path,
    content: post.content,
    body: built.body,
    url: `https://pubky.app/post/${owner}/${post.id}`,
    uri: `pubky://${owner}${post.path}`,
    revision: post.revision,
  };
}
export interface PostPublisher {
  publishPost(
    post: PostDraft,
    signal?: AbortSignal,
  ): Promise<{ url: string; uri: string; verified: true }>;
}
export class PostPublishError extends Error {
  readonly code: string;
  readonly retry: { operation: string; id: string; revision: string };
  constructor(post: PostDraft, cause: unknown) {
    const e = cause as { code?: string; message?: string };
    const detail =
      e?.code === "AUTH_REQUIRED"
        ? { code: e.code, message: e.message ?? "Approve posting access again." }
        : recovery(cause);
    super(
      `${detail.message} Publication is not verified. Retry this saved message (${post.id}); do not create another copy.`,
      { cause },
    );
    this.name = "PostPublishError";
    this.code = detail.code;
    this.retry = { operation: "post.publish", id: post.id, revision: post.revision };
  }
}
export class Posts {
  constructor(
    private store: Store,
    private publisher: PostPublisher,
  ) {}
  private owner() {
    const key = this.store.identity();
    if (!key) throw new Error("Select an identity before composing a post");
    return normalizeKey(key);
  }
  list() {
    return this.store.postDrafts(this.owner());
  }
  get(id: string) {
    parsePostId(id);
    const post = this.store.postDraft(this.owner(), id);
    if (!post) throw new Error("Post draft not found for this identity");
    return post;
  }
  create(content = "") {
    validatePostContent(content);
    const owner = this.owner(),
      built = buildPost(owner, { content: content || "Draft" });
    const post = {
      owner,
      id: built.id,
      path: built.path as `/pub/${string}`,
      content,
      state: "draft" as const,
      createdAt: Date.now(),
      revision: "",
    };
    post.revision = postRevision(post);
    this.store.savePostDraft(post, null);
    return post;
  }
  update(id: string, content: string, revision: string) {
    validatePostContent(content);
    const post = this.get(id);
    if (post.revision !== revision) throw new DraftConflictError();
    if (post.state !== "draft")
      throw new Error(
        "This post has already been submitted. Retry publishing its original message, or create a new draft.",
      );
    const updated = { ...post, content };
    updated.revision = postRevision(updated);
    this.store.savePostDraft(updated, revision);
    return updated;
  }
  discard(id: string, revision: string) {
    const post = this.get(id);
    if (post.state !== "draft")
      throw new Error("Submitted posts cannot be discarded locally; retry to verify publication");
    this.store.deletePostDraft(post.owner, id, revision);
    return { discarded: true, id };
  }
  review(id: string) {
    const post = this.get(id),
      plan = postPlan(post);
    return {
      id,
      owner: post.owner,
      content: post.content,
      state: post.state,
      revision: post.revision,
      url: plan.url,
      uri: plan.uri,
      path: plan.path,
      characters: [...post.content].length,
    };
  }
  async publish(id: string, revision: string, signal?: AbortSignal) {
    let post = this.get(id);
    if (post.revision !== revision) throw new DraftConflictError();
    postPlan(post);
    signal?.throwIfAborted();
    // Persist the fixed destination BEFORE network I/O. Submitted content is immutable,
    // including after a crash or an ambiguous response. Every retry uses this same path.
    if (post.state === "draft") {
      post = { ...post, state: "publishing" };
      this.store.savePostDraft(post, revision, "draft");
    }
    let result: Awaited<ReturnType<PostPublisher["publishPost"]>>;
    try {
      result = await this.publisher.publishPost(post, signal);
    } catch (error) {
      throw new PostPublishError(post, error);
    }
    this.store.savePostDraft({ ...post, state: "published" }, revision);
    return { ...result, id, published: true, revision };
  }
}
