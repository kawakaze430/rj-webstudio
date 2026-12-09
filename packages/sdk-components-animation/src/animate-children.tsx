// SPDX-License-Identifier: AGPL-3.0-or-later
import { forwardRef, type ComponentPropsWithoutRef } from "react";
import type { AnimationAction } from "@webstudio-is/sdk";
import { toValue } from "@webstudio-is/css-engine";
import {
  clamp,
  useElementRef,
  useMotion,
  viewDistance,
  watchProgress,
} from "./shared/motion";

type TimelineAction = Extract<AnimationAction, { type: "view" | "scroll" }>;
type Effect = TimelineAction["animations"][number];
type EventAction = {
  type: "click" | "hover" | "load";
  animations: Effect[];
};

type Props = ComponentPropsWithoutRef<"div"> & {
  action: AnimationAction | EventAction;
  debug?: boolean;
};

const milliseconds = (
  target: Element,
  value: Effect["timing"]["duration"],
  fallback: number
) => {
  if (value === undefined) {
    return fallback;
  }
  const resolved =
    value.type === "var"
      ? getComputedStyle(target).getPropertyValue(value.value).trim()
      : `${value.value}${value.unit}`;
  const amount = Number.parseFloat(resolved);
  return Number.isFinite(amount)
    ? amount * (resolved.endsWith("ms") ? 1 : 1000)
    : fallback;
};

const animate = (target: Element, { keyframes, timing }: Effect) => {
  const frames = keyframes.map(({ offset, styles }) => ({
    ...Object.fromEntries(
      Object.entries(styles).map(([name, value]) => [
        name.startsWith("--")
          ? name
          : name === "float"
            ? "cssFloat"
            : name === "offset"
              ? "cssOffset"
              : name.replace(/-([a-z])/g, (_, letter: string) =>
                  letter.toUpperCase()
                ),
        toValue(value),
      ])
    ),
    ...(offset === undefined ? {} : { offset }),
  }));
  const duration = Math.max(0, milliseconds(target, timing.duration, 1000));
  const delay = milliseconds(target, timing.delay, 0);
  const iterations =
    timing.iterations === "infinite"
      ? Infinity
      : Math.max(0, timing.iterations ?? 1);
  const animation = target.animate(frames, {
    duration,
    delay,
    iterations,
    easing: timing.easing,
    fill: timing.fill ?? "both",
  });
  return {
    animation,
    seek: (progress: number) => {
      animation.currentTime =
        delay +
        progress * duration * (Number.isFinite(iterations) ? iterations : 1);
    },
  };
};

const nearestScrollRoot = (target: Element, horizontal: boolean) => {
  for (
    let parent = target.parentElement;
    parent && parent !== document.documentElement;
    parent = parent.parentElement
  ) {
    const style = getComputedStyle(parent);
    if (
      /^(auto|scroll|hidden)$/.test(
        horizontal ? style.overflowX : style.overflowY
      )
    ) {
      return parent;
    }
  }
  return null;
};

type Range = NonNullable<Effect["timing"]["rangeStart"]>;
type Distance =
  | Range[1]
  | NonNullable<Extract<TimelineAction, { type: "view" }>["insetStart"]>;

const distance = (
  target: Element,
  value: Distance | undefined,
  reference: number
) => {
  if (value === undefined || value.type === "keyword") {
    return 0;
  }
  const css =
    value.type === "var"
      ? getComputedStyle(target).getPropertyValue(value.value).trim()
      : value.type === "unit"
        ? `${value.value}${value.unit}`
        : value.value;
  const amount = Number.parseFloat(css);
  if (!Number.isFinite(amount)) {
    return 0;
  }
  if (css.endsWith("%")) {
    return (amount / 100) * reference;
  }
  if (css.endsWith("rem")) {
    return (
      amount *
      Number.parseFloat(getComputedStyle(document.documentElement).fontSize)
    );
  }
  if (css.endsWith("em")) {
    return amount * Number.parseFloat(getComputedStyle(target).fontSize);
  }
  if (css.endsWith("vw") || css.endsWith("vh")) {
    return (
      (amount / 100) *
      (css.endsWith("vw") ? window.innerWidth : window.innerHeight)
    );
  }
  return amount;
};

const viewRange = (
  range: Range[0],
  size: number,
  viewport: number
): [number, number] => {
  switch (range) {
    case "contain":
      return [Math.min(size, viewport), Math.max(size, viewport)];
    case "entry":
      return [0, Math.min(size, viewport)];
    case "exit":
      return [Math.max(size, viewport), size + viewport];
    case "entry-crossing":
      return [0, size];
    case "exit-crossing":
      return [viewport, viewport + size];
    default:
      return [0, size + viewport];
  }
};

const connectTimeline = (
  target: Element,
  subject: Element,
  action: TimelineAction,
  effect: Effect
) => {
  const verticalWriting = /^(vertical|sideways)/.test(
    getComputedStyle(subject).writingMode
  );
  const horizontal =
    action.axis === "x" ||
    (action.axis === "inline" && !verticalWriting) ||
    ((action.axis === undefined || action.axis === "block") && verticalWriting);
  const root =
    action.type === "scroll" && action.source === "root"
      ? null
      : nearestScrollRoot(subject, horizontal);
  const { animation, seek } = animate(target, effect);
  animation.pause();
  const { rangeStart, rangeEnd } = effect.timing;
  const watcher = watchProgress(
    subject,
    () => {
      let position: number;
      let start: number;
      let end: number;
      if (action.type === "view") {
        const viewport = horizontal
          ? (root?.clientWidth ?? window.innerWidth)
          : (root?.clientHeight ?? window.innerHeight);
        const bounds = viewDistance(
          subject,
          root,
          horizontal,
          distance(subject, action.insetStart, viewport),
          distance(subject, action.insetEnd, viewport)
        );
        position = bounds.position;
        const boundary = (value: Range | undefined, isEnd: boolean) => {
          if (value === undefined) {
            return isEnd ? bounds.size + bounds.viewport : 0;
          }
          const [from, to] = viewRange(value[0], bounds.size, bounds.viewport);
          return from + distance(subject, value[1], to - from);
        };
        start = boundary(rangeStart, false);
        end = boundary(rangeEnd, true);
      } else {
        const scroller =
          root ?? document.scrollingElement ?? document.documentElement;
        const extent = horizontal
          ? scroller.scrollWidth - scroller.clientWidth
          : scroller.scrollHeight - scroller.clientHeight;
        position = horizontal
          ? Math.abs(scroller.scrollLeft)
          : scroller.scrollTop;
        const boundary = (value: Range | undefined, fallback: number) =>
          value
            ? (value[0] === "end" ? extent : 0) +
              distance(subject, value[1], extent)
            : fallback;
        start = boundary(rangeStart, 0);
        end = boundary(rangeEnd, extent);
      }
      if (end === start) {
        seek(0);
      } else {
        seek(clamp((position - start) / (end - start)));
      }
    },
    root
  );
  return () => {
    watcher.dispose();
    animation.cancel();
  };
};

export const AnimateChildren = forwardRef<HTMLDivElement, Props>(
  ({ action, debug, style, children, ...props }, forwarded) => {
    const { element, setElement } = useElementRef(forwarded);
    const setup = (wrapper: HTMLDivElement) => {
      if (!action) {
        return;
      }
      const targets = Array.from(wrapper.children).filter(
        (target) => typeof target.animate === "function"
      );
      const dispose: (() => void)[] = [];
      for (const target of targets) {
        const animations = action.animations.filter(
          (effect) =>
            effect.keyframes.length > 0 &&
            (!effect.enabled?.length ||
              effect.enabled.some(([, enabled]) => enabled))
        );
        if (action.type === "view" || action.type === "scroll") {
          let subject = target;
          if (action.type === "view" && action.subject) {
            try {
              subject =
                wrapper.ownerDocument.querySelector(action.subject) ?? target;
            } catch {
              subject = target;
            }
          }
          for (const effect of animations) {
            dispose.push(connectTimeline(target, subject, action, effect));
          }
          continue;
        }
        let running: Animation[] = [];
        const stop = () => running.forEach((animation) => animation.cancel());
        const play = () => {
          stop();
          running = animations.map(
            (effect) => animate(target, effect).animation
          );
        };
        if (action.type === "load") {
          play();
          dispose.push(stop);
        } else {
          const trigger = action.type === "hover" ? "pointerenter" : "click";
          target.addEventListener(trigger, play);
          dispose.push(() => {
            target.removeEventListener(trigger, play);
            stop();
          });
        }
      }
      return () => dispose.forEach((cleanup) => cleanup());
    };
    useMotion(element, setup);
    return (
      <div
        {...props}
        data-animation-debug={
          debug || (action && "debug" in action && action.debug)
            ? true
            : undefined
        }
        ref={setElement}
        style={{ display: "contents", ...style }}
      >
        {children}
      </div>
    );
  }
);
AnimateChildren.displayName = "AnimateChildren";
