import React from "react";

export interface CardProps extends React.HTMLAttributes<HTMLElement> {
  padding?: "none" | "sm" | "md" | "lg";
  as?: React.ElementType;
}

export function Card({ padding = "md", as: Component = "section", className = "", ...props }: CardProps) {
  return <Component className={`board pad-${padding} ${className}`} {...props} />;
}
