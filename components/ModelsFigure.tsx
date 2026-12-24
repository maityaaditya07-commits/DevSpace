"use client";
import { Hub } from "@lucasmarkes/hairline/react";

/** One workspace, many models: the tile under the pointer rises and its link turns solid. */
export default function ModelsFigure() {
  return <Hub className="figure lg:scale-125" intensity={0.6} aria-label="A hub linked to eight tiles, one for each model you could connect" />;
}
