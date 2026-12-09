// SPDX-License-Identifier: AGPL-3.0-or-later
import { createProgressAnimation } from "./shared/create-progress-animation";

export const VideoAnimation = createProgressAnimation((wrapper) => {
  const video = wrapper.querySelector("video");
  if (video === null) {
    return;
  }
  return {
    update: (progress) => {
      if (video.readyState >= 1 && Number.isFinite(video.duration)) {
        const time = progress * video.duration;
        if (video.currentTime !== time) {
          video.currentTime = time;
        }
      }
    },
    observe: (schedule) => {
      video.pause();
      const pausePlayback = () => video.pause();
      video.addEventListener("play", pausePlayback);
      video.addEventListener("loadedmetadata", schedule);
      video.addEventListener("durationchange", schedule);
      return () => {
        video.removeEventListener("play", pausePlayback);
        video.removeEventListener("loadedmetadata", schedule);
        video.removeEventListener("durationchange", schedule);
      };
    },
  };
});
VideoAnimation.displayName = "VideoAnimation";
