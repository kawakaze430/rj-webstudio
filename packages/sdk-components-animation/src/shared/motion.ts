// SPDX-License-Identifier: AGPL-3.0-or-later
import { useEffect, useRef, type ForwardedRef } from "react";

export const useElementRef = (forwarded: ForwardedRef<HTMLDivElement>) => {
  const element = useRef<HTMLDivElement | null>(null);
  return {
    element,
    setElement: (node: HTMLDivElement | null) => {
      element.current = node;
      if (typeof forwarded === "function") {
        forwarded(node);
      } else if (forwarded) {
        forwarded.current = node;
      }
    },
  };
};

export const useMotion = (
  element: { current: HTMLDivElement | null },
  setup: (node: HTMLDivElement) => (() => void) | undefined
) => {
  useEffect(() => {
    if (typeof window === "undefined" || element.current === null) {
      return;
    }
    const node = element.current;
    const preference = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    let dispose: (() => void) | undefined;
    const update = () => {
      dispose?.();
      dispose = preference?.matches ? undefined : setup(node);
    };
    update();
    preference?.addEventListener("change", update);
    return () => {
      preference?.removeEventListener("change", update);
      dispose?.();
    };
  }, [element, setup]);
};

export const clamp = (value: number) => Math.min(1, Math.max(0, value));

export const watchProgress = (
  subject: Element,
  update: () => void,
  root: Element | null = null
) => {
  let frame: number | undefined;
  const schedule = () => {
    if (frame === undefined) {
      frame = window.requestAnimationFrame(() => {
        frame = undefined;
        update();
      });
    }
  };
  const observer =
    typeof IntersectionObserver === "undefined"
      ? undefined
      : new IntersectionObserver(schedule, { root });
  observer?.observe(subject);
  const resize =
    typeof ResizeObserver === "undefined"
      ? undefined
      : new ResizeObserver(schedule);
  resize?.observe(subject);
  if (root) {
    resize?.observe(root);
  }
  window.addEventListener("scroll", schedule, { capture: true, passive: true });
  window.addEventListener("resize", schedule);
  schedule();
  return {
    schedule,
    dispose: () => {
      observer?.disconnect();
      resize?.disconnect();
      window.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
      if (frame !== undefined) {
        window.cancelAnimationFrame(frame);
      }
    },
  };
};

export const viewDistance = (
  subject: Element,
  root: Element | null,
  horizontal = false,
  insetStart = 0,
  insetEnd = 0
) => {
  const rect = subject.getBoundingClientRect();
  const bounds = root?.getBoundingClientRect();
  const offset = horizontal ? rect.left : rect.top;
  const size = horizontal ? rect.width : rect.height;
  const start = (horizontal ? bounds?.left : bounds?.top) ?? 0;
  const viewport = Math.max(
    0,
    (horizontal
      ? (root?.clientWidth ?? window.innerWidth)
      : (root?.clientHeight ?? window.innerHeight)) -
      insetStart -
      insetEnd
  );
  return {
    position: start + insetStart + viewport - offset,
    size,
    viewport,
  };
};

const easings = {
  linear: "linear",
  easeIn: "ease-in",
  easeInCubic: "cubic-bezier(0.55, 0.055, 0.675, 0.19)",
  easeInQuart: "cubic-bezier(0.895, 0.03, 0.685, 0.22)",
  easeOut: "ease-out",
  easeOutCubic: "cubic-bezier(0.215, 0.61, 0.355, 1)",
  easeOutQuart: "cubic-bezier(0.165, 0.84, 0.44, 1)",
  ease: "ease",
  easeInOutCubic: "cubic-bezier(0.645, 0.045, 0.355, 1)",
  easeInOutQuart: "cubic-bezier(0.77, 0, 0.175, 1)",
};

export type RevealEasing = keyof typeof easings;

export const staggerReveal = (
  subject: HTMLElement,
  targets: Element[],
  slidingWindow: number,
  easing: RevealEasing,
  trigger: "view" | "scroll"
) => {
  if (targets.length === 0 || typeof targets[0].animate !== "function") {
    return;
  }
  const step = 100;
  const duration = Math.max(0, slidingWindow) * step;
  const total = (targets.length - 1) * step + Math.max(duration, 1);
  const animations = targets.map((target, index) =>
    target.animate([{ opacity: 0 }, { opacity: 1 }], {
      duration,
      delay: index * step,
      easing: easings[easing] ?? "linear",
      fill: "both",
    })
  );
  if (trigger === "view" && typeof IntersectionObserver !== "undefined") {
    animations.forEach((animation) => animation.pause());
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        animations.forEach((animation) => animation.play());
        observer.disconnect();
      }
    });
    observer.observe(subject);
    return () => {
      observer.disconnect();
      animations.forEach((animation) => animation.cancel());
    };
  }
  animations.forEach((animation) => animation.pause());
  const watcher = watchProgress(subject, () => {
    const { position, viewport, size } = viewDistance(subject, null);
    const progress = clamp(position / Math.max(1, viewport + size));
    animations.forEach((animation) => {
      animation.currentTime = progress * total;
    });
  });
  return () => {
    watcher.dispose();
    animations.forEach((animation) => animation.cancel());
  };
};
