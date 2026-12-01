import { Suspense, lazy, type Ref } from "react";

import type { ChartHandle, ChartProps } from "./EChart";

export type { ChartHandle } from "./EChart";

// ECharts is the largest library in the app, so it loads with the first chart
// that shows, not with the page: the page draws its figures meanwhile, and the
// chart's box keeps its size, so nothing moves when it arrives (#835).
const EChart = lazy(() => import("./EChart"));

export function Chart({ ref, ...props }: ChartProps & { ref?: Ref<ChartHandle> }) {
  return (
    <Suspense
      fallback={
        <div
          style={{ width: "100%", height: props.height ?? 360 }}
          role={props.label ? "img" : undefined}
          aria-label={props.label}
        />
      }
    >
      <EChart ref={ref} {...props} />
    </Suspense>
  );
}
