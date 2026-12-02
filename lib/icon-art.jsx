// The Blurt app icon: a "b." monogram in Pally (Fontshare, free for commercial use),
// white "b" and lime dot on the brand red. Rendered to PNG by app/icon.jsx and app/apple-icon.jsx.
import { ImageResponse } from "next/og";

const PALLY_TTF =
  "https://cdn.fontshare.com/wf/V5WYWD27XO3LMOQ4EG2MQK4FRPTA5QJ2/ISQNWVNKUKTQCSPRHYNOUSUBYEKTLRCT/T66H3U7F4BLCEXDVQJD4H2MBK7CL3FOD.ttf";

export async function blurtIcon(size, { rounded }) {
  const font = await fetch(PALLY_TTF).then((r) => r.arrayBuffer());
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center",
          background: "#ff3d5e", borderRadius: rounded ? size * 0.24 : 0,
          fontFamily: "Pally", fontSize: size * 0.82, lineHeight: 1, color: "#fff",
          paddingBottom: size * 0.08, letterSpacing: -size * 0.02,
        }}
      >
        b<span style={{ color: "#e6ff3d" }}>.</span>
      </div>
    ),
    { width: size, height: size, fonts: [{ name: "Pally", data: font, weight: 700, style: "normal" }] },
  );
}
