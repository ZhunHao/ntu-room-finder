/** Original walking classroom: decoration, never a room status indicator. */
export function DoodleCharacter({
  tone = "coral",
}: {
  tone?: "coral" | "mint" | "gold";
}) {
  return (
    <svg
      className={`doodle-character doodle-character--${tone}`}
      viewBox="0 0 96 88"
      aria-hidden="true"
      focusable="false"
    >
      <g
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path
          className="doodle-character__body"
          d="M22 16 73 13 77 60 24 63Z"
        />
        <path fill="var(--paper)" d="m30 25 33-2 1 17-33 2Z" />
        <path
          fill="none"
          d="m24 43-12 8-5-4m69-10 11 8 5-5M37 63l-5 14-12 1m39-16 8 12 12-2M41 49q8 7 15-1"
        />
        <path d="M39 33h1m12-1h1" />
      </g>
    </svg>
  );
}
