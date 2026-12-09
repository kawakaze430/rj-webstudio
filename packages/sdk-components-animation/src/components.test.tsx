import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import {
  AnimateChildren,
  AnimateText,
  StaggerAnimation,
  VideoAnimation,
} from "./components";

test("all components render on the server with their content and DOM props", () => {
  const html = renderToStaticMarkup(
    <>
      <AnimateChildren id="children" action={{ type: "view", animations: [] }}>
        <p>Child</p>
      </AnimateChildren>
      <AnimateText id="text" splitBy="word">
        Hello world
      </AnimateText>
      <StaggerAnimation id="stagger">
        <b>First</b>
        <b>Second</b>
      </StaggerAnimation>
      <VideoAnimation id="video" timeline={false}>
        <video muted />
      </VideoAnimation>
    </>
  );
  expect(html).toContain('id="children"');
  expect(html).toContain("<p>Child</p>");
  expect(html).toContain('aria-label="Hello world"');
  expect(html.match(/data-animation-text-part/g)).toHaveLength(2);
  expect(html).toContain("<b>First</b><b>Second</b>");
  expect(html).toContain("<video");
  expect(html).not.toContain("timeline=");
});
