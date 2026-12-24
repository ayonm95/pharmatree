import React from "react";

interface SkeletonProps {
  width?: string | number;
  height?: string | number;
  borderRadius?: string;
}

export function Skeleton({ width = "100%", height = 20, borderRadius = "var(--radius-control)" }: SkeletonProps) {
  return <div aria-hidden="true" className="skeleton-pulse" style={{ width, maxWidth: "100%", height, borderRadius }} />;
}
