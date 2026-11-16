"use client";

import { MotionConfig } from "framer-motion";
import type { ReactNode } from "react";

/** Honors the OS reduced-motion setting for every framer-motion animation —
 *  the CSS damper in globals.css can't reach framer's rAF inline styles. */
export default function MotionProvider({ children }: { children: ReactNode }) {
  return <MotionConfig reducedMotion="user">{children}</MotionConfig>;
}
