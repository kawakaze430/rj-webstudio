// SPDX-License-Identifier: AGPL-3.0-or-later
import { forwardRef, type ComponentPropsWithoutRef } from "react";
import {
  clamp,
  useElementRef,
  useMotion,
  viewDistance,
  watchProgress,
} from "./motion";

type Props = ComponentPropsWithoutRef<"div"> & { timeline?: boolean };
type Setup = (wrapper: HTMLDivElement) =>
  | {
      update: (progress: number) => void;
      observe?: (schedule: () => void) => () => void;
    }
  | undefined;

export const createProgressAnimation = (createEffect: Setup) =>
  forwardRef<HTMLDivElement, Props>(
    ({ timeline = true, children, ...props }, forwarded) => {
      const { element, setElement } = useElementRef(forwarded);
      const setup = (wrapper: HTMLDivElement) => {
        const effect = timeline ? createEffect(wrapper) : undefined;
        if (effect === undefined) {
          return;
        }
        const watcher = watchProgress(wrapper, () => {
          const { position, size, viewport } = viewDistance(wrapper, null);
          effect.update(clamp(position / Math.max(1, size + viewport)));
        });
        const unsubscribe = effect.observe?.(watcher.schedule);
        return () => {
          watcher.dispose();
          unsubscribe?.();
        };
      };
      useMotion(element, setup);
      return (
        <div {...props} ref={setElement}>
          {children}
        </div>
      );
    }
  );
