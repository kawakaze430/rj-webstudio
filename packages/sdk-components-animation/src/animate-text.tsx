// SPDX-License-Identifier: AGPL-3.0-or-later
import {
  Children,
  cloneElement,
  forwardRef,
  isValidElement,
  type ComponentPropsWithoutRef,
  type ReactNode,
} from "react";
import {
  staggerReveal,
  useElementRef,
  useMotion,
  type RevealEasing,
} from "./shared/motion";

type Split = "char" | "space" | 'symbol "#"' | 'symbol "~"' | "word" | "line";

type Props = ComponentPropsWithoutRef<"div"> & {
  slidingWindow?: number;
  easing?: RevealEasing;
  splitBy?: Split;
  trigger?: "view" | "scroll";
};

const splitText = (text: string, split: Split) => {
  switch (split) {
    case "char":
      return typeof Intl.Segmenter === "function"
        ? Array.from(
            new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(
              text
            ),
            ({ segment }) => segment
          )
        : Array.from(text);
    case "line":
      return text.split(/(\r?\n)/);
    case 'symbol "#"':
      return text.split(/(#)/);
    case 'symbol "~"':
      return text.split(/(~)/);
    default:
      return text.split(/(\s+)/);
  }
};

const renderParts = (
  children: ReactNode,
  split: Split,
  hideParts: boolean
): ReactNode =>
  Children.map(children, (child) => {
    if (typeof child === "string" || typeof child === "number") {
      return splitText(String(child), split).map((part, index) =>
        part.trim() === "" ||
        (split.startsWith("symbol") && /^[#~]$/.test(part)) ? (
          part
        ) : (
          <span
            key={index}
            aria-hidden={hideParts || undefined}
            data-animation-text-part
          >
            {part}
          </span>
        )
      );
    }
    if (
      isValidElement<{ children?: ReactNode }>(child) &&
      child.props.children !== undefined
    ) {
      return cloneElement(
        child,
        undefined,
        renderParts(child.props.children, split, hideParts)
      );
    }
    return child;
  });

export const AnimateText = forwardRef<HTMLDivElement, Props>(
  (
    {
      slidingWindow = 5,
      easing = "linear",
      splitBy = "char",
      trigger = "view",
      children,
      style,
      ...props
    },
    forwarded
  ) => {
    const { element, setElement } = useElementRef(forwarded);
    const setup = (wrapper: HTMLDivElement) =>
      staggerReveal(
        wrapper,
        Array.from(wrapper.querySelectorAll("[data-animation-text-part]")),
        slidingWindow,
        easing,
        trigger
      );
    useMotion(element, setup);
    const plain = typeof children === "string" || typeof children === "number";
    return (
      <div
        {...props}
        ref={setElement}
        role={props.role ?? (plain ? "group" : undefined)}
        style={
          splitBy === "line" ? { whiteSpace: "pre-line", ...style } : style
        }
        aria-label={
          props["aria-label"] ?? (plain ? String(children) : undefined)
        }
      >
        {renderParts(children, splitBy, plain)}
      </div>
    );
  }
);
AnimateText.displayName = "AnimateText";
