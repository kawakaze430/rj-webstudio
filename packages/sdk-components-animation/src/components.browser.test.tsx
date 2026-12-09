import type { ReactNode } from "react";
import { act } from "react-dom/test-utils";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  AnimateChildren,
  AnimateText,
  StaggerAnimation,
  VideoAnimation,
} from "./components";

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let onIntersect: IntersectionObserverCallback;
const disconnect = vi.fn();
const pause = vi.fn();
const cancel = vi.fn();
const play = vi.fn();
const animation = { pause, cancel, play, currentTime: null as number | null };

const render = async (child: ReactNode) => {
  await act(async () => root.render(child));
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(window, "matchMedia").mockImplementation(
    () =>
      ({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }) as unknown as MediaQueryList
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: IntersectionObserverCallback) {
        onIntersect = callback;
      }
      observe() {}
      disconnect = disconnect;
    }
  );
  vi.spyOn(Element.prototype, "animate").mockReturnValue(
    animation as unknown as Animation
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

test("click actions apply authored timing to direct children and cancel on unmount", async () => {
  await render(
    <AnimateChildren
      action={{
        type: "click",
        animations: [
          {
            keyframes: [
              {
                styles: { opacity: { type: "unit", unit: "number", value: 0 } },
              },
            ],
            timing: {
              duration: { type: "unit", unit: "s", value: 0.4 },
              delay: { type: "unit", unit: "ms", value: 30 },
              easing: "ease-in",
            },
          },
        ],
      }}
    >
      <button>
        Animate<span>Nested</span>
      </button>
    </AnimateChildren>
  );
  expect(Element.prototype.animate).not.toHaveBeenCalled();
  host.querySelector("button")?.click();
  expect(Element.prototype.animate).toHaveBeenCalledWith(
    [{ opacity: "0" }],
    expect.objectContaining({ duration: 400, delay: 30, easing: "ease-in" })
  );
  await render(null);
  expect(cancel).toHaveBeenCalledOnce();
});

test("text preserves graphemes and plays when it enters view", async () => {
  await render(<AnimateText splitBy="char">👩🏽‍🚀 A</AnimateText>);
  expect(host.querySelector("div")?.getAttribute("aria-label")).toBe("👩🏽‍🚀 A");
  expect(host.querySelectorAll("[data-animation-text-part]")).toHaveLength(2);
  expect(pause).toHaveBeenCalledTimes(2);
  onIntersect(
    [{ isIntersecting: true } as IntersectionObserverEntry],
    {} as IntersectionObserver
  );
  expect(play).toHaveBeenCalledTimes(2);
  await render(null);
  expect(disconnect).toHaveBeenCalled();
  expect(cancel).toHaveBeenCalledTimes(2);
});

test("stagger delays direct children and disables animation for reduced motion", async () => {
  await render(
    <StaggerAnimation slidingWindow={2}>
      <i>
        <span>Nested</span>
      </i>
      <b>Second</b>
    </StaggerAnimation>
  );
  expect(Element.prototype.animate).toHaveBeenNthCalledWith(
    2,
    expect.any(Array),
    expect.objectContaining({ delay: 100, duration: 200 })
  );
  await render(null);
  expect(cancel).toHaveBeenCalledTimes(2);
  vi.mocked(window.matchMedia).mockImplementation(
    () =>
      ({
        matches: true,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }) as unknown as MediaQueryList
  );
  vi.mocked(Element.prototype.animate).mockClear();
  await render(
    <StaggerAnimation>
      <i>Visible</i>
    </StaggerAnimation>
  );
  expect(Element.prototype.animate).not.toHaveBeenCalled();
  expect(host.textContent).toBe("Visible");
});

test("video waits for metadata and scrubs on a frame", async () => {
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(
    () => undefined
  );
  const nextFrame = () =>
    new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  await render(
    <VideoAnimation>
      <video />
    </VideoAnimation>
  );
  const video = host.querySelector("video")!;
  const wrapper = video.parentElement!;
  vi.spyOn(wrapper, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, innerHeight / 2, 100, 0)
  );
  const seek = vi
    .spyOn(video, "currentTime", "set")
    .mockImplementation(() => undefined);
  const ready = vi.spyOn(video, "readyState", "get").mockReturnValue(0);
  await nextFrame();
  expect(seek).not.toHaveBeenCalled();
  ready.mockReturnValue(1);
  vi.spyOn(video, "duration", "get").mockReturnValue(20);
  video.dispatchEvent(new Event("loadedmetadata"));
  await nextFrame();
  expect(seek).toHaveBeenCalledWith(10);
  await render(null);
  seek.mockClear();
  video.dispatchEvent(new Event("loadedmetadata"));
  await nextFrame();
  expect(seek).not.toHaveBeenCalled();
});

test("view ranges scrub the authored keyframes and disconnect on unmount", async () => {
  const nextFrame = () =>
    new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  await render(
    <AnimateChildren
      action={{
        type: "view",
        animations: [
          {
            keyframes: [{ styles: {} }, { styles: {} }],
            timing: {
              rangeStart: ["cover", { type: "unit", value: 25, unit: "%" }],
              rangeEnd: ["cover", { type: "unit", value: 75, unit: "%" }],
            },
          },
        ],
      }}
    >
      <p>View target</p>
    </AnimateChildren>
  );
  const target = host.querySelector("p")!;
  vi.spyOn(target, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, innerHeight / 2, 100, 0)
  );
  window.dispatchEvent(new Event("scroll"));
  await nextFrame();
  expect(animation.currentTime).toBe(500);
  await render(null);
  expect(disconnect).toHaveBeenCalled();
  expect(cancel).toHaveBeenCalledOnce();
});

test("hover restarts its animation and reduced motion cancels active effects", async () => {
  let change: () => void = () => undefined;
  const preference = {
    matches: false,
    addEventListener: vi.fn((_name: string, callback: () => void) => {
      change = callback;
    }),
    removeEventListener: vi.fn(),
  };
  vi.mocked(window.matchMedia).mockReturnValue(
    preference as unknown as MediaQueryList
  );
  await render(
    <AnimateChildren
      action={{
        type: "hover",
        animations: [{ keyframes: [{ styles: {} }], timing: {} }],
      }}
    >
      <button>Hover target</button>
    </AnimateChildren>
  );
  const target = host.querySelector("button")!;
  target.dispatchEvent(new Event("pointerenter"));
  target.dispatchEvent(new Event("pointerenter"));
  expect(Element.prototype.animate).toHaveBeenCalledTimes(2);
  expect(cancel).toHaveBeenCalledOnce();
  preference.matches = true;
  change();
  expect(cancel).toHaveBeenCalledTimes(2);
  target.dispatchEvent(new Event("pointerenter"));
  expect(Element.prototype.animate).toHaveBeenCalledTimes(2);
});
