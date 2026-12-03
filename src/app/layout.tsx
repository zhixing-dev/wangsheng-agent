import type { Metadata } from "next";
import { loadScene } from "@/lib/agent/persona";
import "./globals.css";

const scene = loadScene();

export const metadata: Metadata = {
  title: scene.title,
  description: scene.logline,
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
