// F038 (spec section 0.10): a post's image grid (1-4 cells) and its lightbox.
// Note: this file is kept ASCII-only on purpose (non-ASCII characters are built with String.fromCodePoint).

import { useId, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import type { Post, PostImage } from "../api/types";
import { useApi } from "../context/config";
import { postImageFallbackAlt, postImageLabel, postImagesOf, singleImageRatio } from "../posts";
import { useModal } from "./useModal";

const LEFT = String.fromCodePoint(0x2190);
const RIGHT = String.fromCodePoint(0x2192);

export const POST_IMAGE_UNAVAILABLE = "Image unavailable";

export type PostImageLightboxProps = {
  images: PostImage[];
  /** 0-based index of the image shown. */
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
  /** The author's display name, falling back to the username (the fallback alt text). */
  name: string;
  /** Ids of images whose files failed to load: their figure shows `Image unavailable`. */
  broken?: ReadonlySet<string>;
  /** Where focus goes on close when the opener is gone (see `useModal`). */
  returnFocus?: () => HTMLElement | null | undefined;
};

/** F038 section 0.10: one post's images, full size, with Previous / Next, `Open image` and `Close`. */
export function PostImageLightbox({ images, index, onIndex, onClose, name, broken, returnFocus }: PostImageLightboxProps) {
  const api = useApi();
  const uid = useId();
  const titleId = `${uid}-title`;
  const ref = useModal<HTMLDivElement>(true, onClose, { returnFocus });
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const n = images.length;
  const img = images[index];
  if (!img) return null;
  const k = index + 1;
  const unavailable = failed.has(img.id) || !!broken?.has(img.id);
  const fullUrl = api.url(img.imageUrl);

  const go = (to: number) => {
    if (to >= 0 && to < n && to !== index) onIndex(to);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowLeft" && index > 0) {
      e.preventDefault();
      go(index - 1);
    } else if (e.key === "ArrowRight" && index < n - 1) {
      e.preventDefault();
      go(index + 1);
    }
  };
  const onBackdrop = (e: MouseEvent<HTMLDivElement>) => {
    if (e.target === e.currentTarget) onClose();
  };

  return (
    <div className="pf-modal-backdrop" onMouseDown={onBackdrop}>
      <div className="pf-modal pf-modal--wide pf-lightbox" role="dialog" aria-modal="true" aria-labelledby={titleId} ref={ref} onKeyDown={onKeyDown}>
        <h2 id={titleId} className="pf-sr-only">
          {n === 1 ? "Image" : `Image ${k} of ${n}`}
        </h2>
        <figure className="pf-lightbox__figure">
          {unavailable ? (
            <div className="pf-post-images__cell is-broken pf-lightbox__broken">
              <span className="pf-muted pf-small">{POST_IMAGE_UNAVAILABLE}</span>
            </div>
          ) : (
            <img
              key={img.id}
              src={fullUrl}
              alt={img.alt || postImageFallbackAlt(k, n, name)}
              width={img.width}
              height={img.height}
              onError={() => setFailed((s) => new Set(s).add(img.id))}
            />
          )}
          {img.alt && <figcaption className="pf-lightbox__caption">{img.alt}</figcaption>}
        </figure>
        <div className="pf-shot-dialog__actions">
          {n > 1 && (
            <>
              {/* aria-disabled (not disabled) at the ends, so focus and the arrow keys keep working. */}
              <button type="button" className="pf-btn pf-btn--sm pf-btn--ghost" onClick={() => go(index - 1)} aria-disabled={index === 0} aria-label="Previous image">
                {LEFT}
              </button>
              <button type="button" className="pf-btn pf-btn--sm pf-btn--ghost" onClick={() => go(index + 1)} aria-disabled={index >= n - 1} aria-label="Next image">
                {RIGHT}
              </button>
            </>
          )}
          <span className="pf-shot-dialog__spacer" />
          <a className="pf-btn pf-btn--sm" href={fullUrl} target="_blank" rel="noopener">
            Open image
          </a>
          <button type="button" className="pf-btn pf-btn--sm pf-btn--ghost" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * F038 section 0.10: the image grid of a post card (nothing without images). Each image is a button that opens the
 * lightbox at that image; an image whose file fails to load becomes a plain `Image unavailable` cell.
 */
export function PostImages({ post }: { post: Pick<Post, "images" | "author"> }) {
  const api = useApi();
  const images = postImagesOf(post);
  const [open, setOpen] = useState<number | null>(null);
  const [broken, setBroken] = useState<ReadonlySet<string>>(() => new Set());
  const gridRef = useRef<HTMLDivElement>(null);
  const n = images.length;
  if (n === 0) return null;
  const name = post.author.displayName || post.author.username;

  // When the opener is gone (its image broke while the lightbox was open), focus goes to the first cell still a button.
  const fallbackFocus = () => gridRef.current?.querySelector<HTMLElement>("button.pf-post-images__cell") ?? null;

  const cell = (img: PostImage, i: number) => {
    const k = i + 1;
    const style = n === 1 ? { aspectRatio: String(singleImageRatio(img.width, img.height)) } : undefined;
    if (broken.has(img.id)) {
      return (
        <div key={img.id} className="pf-post-images__cell is-broken" style={style}>
          <span className="pf-muted pf-small">{POST_IMAGE_UNAVAILABLE}</span>
        </div>
      );
    }
    return (
      <button key={img.id} type="button" className="pf-post-images__cell" aria-label={postImageLabel(k, n, img.alt)} style={style} onClick={() => setOpen(i)}>
        <img
          src={api.url(img.thumbUrl)}
          alt=""
          loading="lazy"
          decoding="async"
          width={img.width}
          height={img.height}
          onError={() => setBroken((s) => new Set(s).add(img.id))}
        />
        {img.alt ? (
          <span className="pf-post-images__alt" aria-hidden="true">
            ALT
          </span>
        ) : null}
      </button>
    );
  };

  return (
    <>
      <div className="pf-post-images" data-count={n} ref={gridRef}>
        {images.map(cell)}
      </div>
      {open !== null && images[open] && (
        <PostImageLightbox images={images} index={open} onIndex={setOpen} onClose={() => setOpen(null)} name={name} broken={broken} returnFocus={fallbackFocus} />
      )}
    </>
  );
}
