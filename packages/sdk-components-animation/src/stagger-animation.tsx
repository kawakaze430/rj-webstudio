// SPDX-License-Identifier: AGPL-3.0-or-later
import { forwardRef, type ComponentPropsWithoutRef } from "react";
import {
  staggerReveal,
  useElementRef,
  useMotion,
  type RevealEasing,
} from "./shared/motion";

type Props = ComponentPropsWithoutRef<"div"> & {
  slidingWindow?: number;
  easing?: RevealEasing;
  trigger?: "view" | "scroll";
};

export const StaggerAnimation = forwardRef<HTMLDivElement, Props>(
  (
    {
      slidingWindow = 1,
      easing = "linear",
      trigger = "view",
      children,
      ...props
    },
    forwarded
  ) => {
    const { element, setElement } = useElementRef(forwarded);
    const setup = (wrapper: HTMLDivElement) =>
      staggerReveal(
        wrapper,
        Array.from(wrapper.children),
        slidingWindow,
        easing,
        trigger
      );
    useMotion(element, setup);
    return (
      <div {...props} ref={setElement}>
        {children}
      </div>
    );
  }
);
StaggerAnimation.displayName = "StaggerAnimation";
