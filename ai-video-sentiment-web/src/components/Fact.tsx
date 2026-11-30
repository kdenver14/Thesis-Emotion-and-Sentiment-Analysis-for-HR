import type { ReactNode } from "react";
import type { IconType } from "react-icons";

export function Fact({
  icon: Icon,
  label,
  children,
}: {
  icon: IconType;
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="flex items-center gap-1.5" title={label}>
      <dt>
        <Icon className="h-3.5 w-3.5 text-gray-500" aria-hidden />
        <span className="sr-only">{label}</span>
      </dt>
      <dd className="text-gray-700">{children}</dd>
    </div>
  );
}
