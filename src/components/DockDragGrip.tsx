export function DockDragGrip({ orientation = "horizontal" }: { orientation?: "horizontal" | "vertical" }) {
  if (orientation === "vertical") {
    return (
      <svg className="dw-dock-grip" width="10" height="14" viewBox="0 0 10 14" fill="currentColor" aria-hidden="true">
        <circle cx="3" cy="3" r="1" />
        <circle cx="7" cy="3" r="1" />
        <circle cx="3" cy="7" r="1" />
        <circle cx="7" cy="7" r="1" />
        <circle cx="3" cy="11" r="1" />
        <circle cx="7" cy="11" r="1" />
      </svg>
    );
  }
  return (
    <svg className="dw-dock-grip" width="14" height="10" viewBox="0 0 14 10" fill="currentColor" aria-hidden="true">
      <circle cx="3" cy="3" r="1" />
      <circle cx="7" cy="3" r="1" />
      <circle cx="11" cy="3" r="1" />
      <circle cx="3" cy="7" r="1" />
      <circle cx="7" cy="7" r="1" />
      <circle cx="11" cy="7" r="1" />
    </svg>
  );
}
