// Line icons drawn for the one-shelf boards (docs/design/2026-11-one-shelf).
// All are decorative: the control that holds one carries the name.
type IconProps = { size?: number; strokeWidth?: number };
const base = (size: number) => ({ width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': true as const, focusable: false as const, fill: 'none', stroke: 'currentColor', strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const });

export function PersonIcon({ size = 24, strokeWidth = 1.8 }: IconProps) {
  return <svg {...base(size)} strokeWidth={strokeWidth}><circle cx="12" cy="8" r="4" /><path d="M4 20c1.5-4 5-5 8-5s6.5 1 8 5" /></svg>;
}
export function SettingsGlyph({ size = 24, strokeWidth = 1.8 }: IconProps) {
  return <svg {...base(size)} strokeWidth={strokeWidth}><path d="M10 3h4l.6 2.5 2 .9 2.3-1.3 2 3.5-1.8 1.7v2.4l1.8 1.7-2 3.5-2.3-1.3-2 .9-.6 2.5h-4l-.6-2.5-2-.9-2.3 1.3-2-3.5L5 12.7v-2.4L3.1 8.6l2-3.5 2.3 1.3 2-.9z" /><circle cx="12" cy="11.5" r="3" /></svg>;
}
export function SearchGlyph({ size = 20, strokeWidth = 2 }: IconProps) {
  return <svg {...base(size)} strokeWidth={strokeWidth}><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>;
}
export function BarcodeGlyph({ size = 24, strokeWidth = 1.8 }: IconProps) {
  return <svg {...base(size)} strokeWidth={strokeWidth}><path d="M4 7V5h3M17 5h3v2M4 17v2h3M17 19h3v-2M8 9v6M10.5 9v6M13.5 9v6M16 9v6" /></svg>;
}
export function LibraryGlyph({ size = 15, strokeWidth = 2.2 }: IconProps) {
  return <svg {...base(size)} strokeWidth={strokeWidth}><path d="M4 20h16M6 20V9l6-4 6 4v11M10 20v-5h4v5" /></svg>;
}
export function CloseGlyph({ size = 22, strokeWidth = 2 }: IconProps) {
  return <svg {...base(size)} strokeWidth={strokeWidth}><path d="M6 6l12 12M18 6L6 18" /></svg>;
}
export function ChevronGlyph({ size = 20, strokeWidth = 2 }: IconProps) {
  return <svg {...base(size)} strokeWidth={strokeWidth}><path d="M9 5l7 7-7 7" /></svg>;
}
export function ShelfViewGlyph({ size = 20, strokeWidth = 1.8 }: IconProps) {
  return <svg {...base(size)} strokeWidth={strokeWidth}><path d="M3 19h18M6 19V7h4v12M10 19V5h3v14M14.5 19l-1-11 3-.5L18 19" /></svg>;
}
export function ListViewGlyph({ size = 20, strokeWidth = 1.8 }: IconProps) {
  return <svg {...base(size)} strokeWidth={strokeWidth}><path d="M8 7h12M8 12h12M8 17h12M4 7h.01M4 12h.01M4 17h.01" /></svg>;
}
export function BookmarkGlyph({ size = 15, strokeWidth = 2.2 }: IconProps) {
  return <svg {...base(size)} strokeWidth={strokeWidth}><path d="M7 4h10v16l-5-4-5 4z" /></svg>;
}
export function BackGlyph({ size = 18, strokeWidth = 2 }: IconProps) {
  return <svg {...base(size)} strokeWidth={strokeWidth}><path d="M15 5l-7 7 7 7" /></svg>;
}
export function CameraOffGlyph({ size = 30, strokeWidth = 1.8 }: IconProps) {
  return <svg {...base(size)} strokeWidth={strokeWidth}><path d="M4 8h3l2-3h6l2 3h3v11H4zM3 3l18 18" /><circle cx="12" cy="13" r="3.5" /></svg>;
}
export function LocateGlyph({ size = 20, strokeWidth = 2 }: IconProps) {
  return <svg {...base(size)} strokeWidth={strokeWidth}><circle cx="12" cy="12" r="3" /><path d="M12 2v4M12 18v4M2 12h4M18 12h4" /></svg>;
}
export function PinGlyph({ size = 20, strokeWidth = 1.8 }: IconProps) {
  return <svg {...base(size)} strokeWidth={strokeWidth}><path d="M12 21s7-6.2 7-11a7 7 0 10-14 0c0 4.8 7 11 7 11z" /><circle cx="12" cy="10" r="2.5" /></svg>;
}
export function TickGlyph({ size = 20, strokeWidth = 2.4 }: IconProps) {
  return <svg {...base(size)} strokeWidth={strokeWidth}><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>;
}
export function PlusGlyph({ size = 20, strokeWidth = 2.2 }: IconProps) {
  return <svg {...base(size)} strokeWidth={strokeWidth}><path d="M12 5v14M5 12h14" /></svg>;
}
export function ExternalGlyph({ size = 18, strokeWidth = 1.8 }: IconProps) {
  return <svg {...base(size)} strokeWidth={strokeWidth}><path d="M14 5h5v5M19 5l-8 8M11 7H6v11h11v-5" /></svg>;
}
export function FoundGlyph({ size = 18, strokeWidth = 2.4 }: IconProps) {
  return <svg {...base(size)} strokeWidth={strokeWidth}><circle cx="12" cy="12" r="9" /><path d="M8 12.5l2.8 2.8L16.5 9.5" /></svg>;
}
export function DashGlyph({ size = 18, strokeWidth = 2.4 }: IconProps) {
  return <svg {...base(size)} strokeWidth={strokeWidth}><path d="M7 12h10" /></svg>;
}
/** A broken circle: the library was not checked (couldn't check), never read as "not found". */
export function NotCheckedGlyph({ size = 18, strokeWidth = 2.2 }: IconProps) {
  return <svg {...base(size)} strokeWidth={strokeWidth}><circle cx="12" cy="12" r="9" strokeDasharray="3.5 3.2" /></svg>;
}
export function UnsureGlyph({ size = 18, strokeWidth = 2.2 }: IconProps) {
  return <svg {...base(size)} strokeWidth={strokeWidth}><circle cx="12" cy="12" r="9" /><path d="M9.6 9.4a2.5 2.5 0 014.8.9c0 1.7-2.4 2.2-2.4 3.7M12 17h.01" /></svg>;
}
export function RetryGlyph({ size = 20, strokeWidth = 2.2 }: IconProps) {
  return <svg {...base(size)} strokeWidth={strokeWidth}><path d="M20 12a8 8 0 11-2.34-5.66" /><path d="M20 4v4.5h-4.5" /></svg>;
}
export function SpinnerGlyph({ size = 18, strokeWidth = 2.6 }: IconProps) {
  return <svg {...base(size)} strokeWidth={strokeWidth}><circle cx="12" cy="12" r="8" strokeOpacity=".25" /><path d="M12 4a8 8 0 018 8" /></svg>;
}
export function WarningGlyph({ size = 20, strokeWidth = 2 }: IconProps) {
  return <svg {...base(size)} strokeWidth={strokeWidth}><path d="M12 4l9 16H3zM12 10v4M12 17h.01" /></svg>;
}
export function AlertGlyph({ size = 18, strokeWidth = 2 }: IconProps) {
  return <svg {...base(size)} strokeWidth={strokeWidth}><circle cx="12" cy="12" r="9" /><path d="M12 7.5v5M12 16h.01" /></svg>;
}
export function OfflineGlyph({ size = 18, strokeWidth = 2 }: IconProps) {
  return <svg {...base(size)} strokeWidth={strokeWidth}><path d="M2 8.5a15 15 0 0120 0M5.5 12a10 10 0 0113 0M9 15.5a5 5 0 016 0M12 19h.01M3 3l18 18" /></svg>;
}
/** Open-book emblem with an oxblood ribbon bookmark beside the wordmark. */
export function BrandMark({ size = 22 }: { size?: number }) {
  return <svg className="brand-mark" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none">
    <path d="M2.5 5.2C2.5 4.5 3.1 4 3.8 4H9c1.5 0 2.6.7 3 1.8.4-1.1 1.5-1.8 3-1.8h5.2c.7 0 1.3.5 1.3 1.2v13.1c0 .7-.6 1.2-1.3 1.2H15c-1.5 0-2.6.6-3 1.5-.4-.9-1.5-1.5-3-1.5H3.8c-.7 0-1.3-.5-1.3-1.2V5.2Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
    <path d="M12 5.8v15.1" stroke="currentColor" strokeWidth="1.4" />
    <path d="M15.2 4v7.6l1.8-1.3 1.8 1.3V4" fill="var(--reader-accent, #963222)" />
  </svg>;
}
/** Open-book format icon used beside library catalog record rows. */
export function BookFormatGlyph({ size = 15, strokeWidth = 1.7 }: IconProps) {
  return <svg {...base(size)} strokeWidth={strokeWidth}><path d="M2.5 5.5A1.5 1.5 0 0 1 4 4h5a3 3 0 0 1 3 3v12.5a2.5 2.5 0 0 0-2.5-2.5H4a1.5 1.5 0 0 1-1.5-1.5V5.5Z" /><path d="M21.5 5.5A1.5 1.5 0 0 0 20 4h-5a3 3 0 0 0-3 3v12.5a2.5 2.5 0 0 1 2.5-2.5H20a1.5 1.5 0 0 0 1.5-1.5V5.5Z" /></svg>;
}
export function TrashGlyph({ size = 18, strokeWidth = 2 }: IconProps) {
  return <svg {...base(size)} strokeWidth={strokeWidth}><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" /></svg>;
}
export function SlidersGlyph({ size = 18, strokeWidth = 1.9 }: IconProps) {
  return <svg {...base(size)} strokeWidth={strokeWidth}><path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0" /><circle cx="16" cy="6" r="2" /><circle cx="10" cy="12" r="2" /><circle cx="18" cy="18" r="2" /></svg>;
}
