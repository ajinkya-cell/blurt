import { Nunito } from "next/font/google";
import "./globals.css";

const nunito = Nunito({ subsets: ["latin"], weight: ["600", "700", "800", "900"], variable: "--font-nunito" });

export const metadata = {
  title: "Blurt — blurt it, we'll sort it",
  description: "Rant about what's on your plate. Get a clean to-do list.",
};

export const viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#f5f2ea",
};

// Apply the saved theme and light/dark choice before first paint so the page doesn't flash.
const themeScript = `try{var g=function(k,d){try{return JSON.parse(localStorage.getItem("sl:"+k))||d}catch(e){return d}};var a=g("appearance","light");var r=document.documentElement;r.dataset.theme=g("theme","original");r.dataset.appearance=a==="dark"||(a==="system"&&matchMedia("(prefers-color-scheme: dark)").matches)?"dark":"light"}catch(e){}`;

export default function RootLayout({ children }) {
  return (
    <html lang="en" className={nunito.variable} data-theme="original" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
        {/* Pally (Fontshare) for the "blurt." wordmark, matching the app icon. */}
        <link rel="preconnect" href="https://api.fontshare.com" crossOrigin="" />
        <link rel="stylesheet" href="https://api.fontshare.com/v2/css?f[]=pally@700&display=swap" />
      </head>
      <body>{children}</body>
    </html>
  );
}
