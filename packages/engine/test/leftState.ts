import type { Pixels } from "../src/screens/pngScale.ts";

export const LEAVES_STATE = `<!doctype html><html><body style="margin:0;background:#00f">
<script>document.cookie = "leak=1; max-age=3600; path=/"; localStorage.setItem("leak", "1");</script>
</body></html>`;

export const SEES_STATE = `<!doctype html><html><body style="margin:0;height:100vh">
<script>document.body.style.background = document.cookie.includes("leak=") || localStorage.getItem("leak") !== null ? "#f00" : "#0f0";</script>
</body></html>`;

export const middleColour = (pixels: Pixels): "red" | "green" | "other" => {
  const at = (Math.floor(pixels.height / 2) * pixels.width + Math.floor(pixels.width / 2)) * pixels.channels;
  const [r, g, b] = [pixels.data[at]!, pixels.data[at + 1]!, pixels.data[at + 2]!];
  if (r > 200 && g < 60 && b < 60) return "red";
  if (g > 200 && r < 60 && b < 60) return "green";
  return "other";
};
