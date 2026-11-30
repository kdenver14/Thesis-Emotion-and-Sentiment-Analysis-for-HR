"use client";

import dynamic from "next/dynamic";

// Keeps recharts out of the first load. ssr:false only works from a client file.
export const BreakdownDonutLazy = dynamic(
  () => import("./BreakdownDonut").then((m) => m.BreakdownDonut),
  {
    ssr: false,
    loading: () => (
      <div className="h-40 w-40 animate-pulse rounded-full bg-gray-50" />
    ),
  },
);
