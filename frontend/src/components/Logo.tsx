import { useId } from 'react';
import { cn } from '../lib/cn';

export function Logo({ size = 36, className }: { size?: number; className?: string }) {
  const id = useId().replace(/:/g, '');
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" className={cn('shrink-0', className)} aria-hidden="true">
      <defs>
        <linearGradient id={`lg-${id}`} x1="4" y1="4" x2="62" y2="62" gradientUnits="userSpaceOnUse">
          <stop stopColor="#7de0c8" />
          <stop offset="0.5" stopColor="#34c3a3" />
          <stop offset="1" stopColor="#0f9f83" />
        </linearGradient>
        <linearGradient id={`lgs-${id}`} x1="8" y1="8" x2="56" y2="56" gradientUnits="userSpaceOnUse">
          <stop stopColor="#ffffff" stopOpacity="0.32" />
          <stop offset="0.5" stopColor="#ffffff" stopOpacity="0" />
        </linearGradient>
      </defs>
      <rect x="1" y="1" width="62" height="62" rx="16" fill={`url(#lg-${id})`} />
      <rect x="1" y="1" width="62" height="62" rx="16" fill={`url(#lgs-${id})`} />
      <path
        d="M18 19v26h28"
        fill="none"
        stroke="#f4fffb"
        strokeWidth="5.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M25 37.5 33.5 28l6.2 6.4L48 23"
        fill="none"
        stroke="#f4fffb"
        strokeWidth="4.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="48" cy="23" r="3.2" fill="#ffffff" fillOpacity="0.92" />
    </svg>
  );
}
