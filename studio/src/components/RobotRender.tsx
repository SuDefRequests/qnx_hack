export function RobotRender({ className = "" }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 320 210"
      role="img"
      aria-label="Illustration of the WarehouseBot autonomous mobile robot"
    >
      <defs>
        <linearGradient id="rb-body" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#ffffff" />
          <stop offset="0.62" stopColor="#eef1f7" />
          <stop offset="1" stopColor="#dde3ee" />
        </linearGradient>
        <linearGradient id="rb-lid" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#2a3a56" />
          <stop offset="1" stopColor="#151f31" />
        </linearGradient>
        <linearGradient id="rb-wheel" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#3a4356" />
          <stop offset="1" stopColor="#222836" />
        </linearGradient>
      </defs>

      <ellipse cx="160" cy="184" rx="118" ry="12" fill="#e4e8f0" />

      <g>
        {/* chassis */}
        <path
          d="M58 128 C58 104 78 90 110 88 H210 C242 90 262 104 262 128 L254 158 C252 168 244 174 232 174 H88 C76 174 68 168 66 158 Z"
          fill="url(#rb-body)"
          stroke="#d3d9e5"
          strokeWidth="1"
        />
        {/* top lid */}
        <path
          d="M96 92 C96 78 112 70 132 70 H188 C208 70 224 78 224 92 L218 112 H102 Z"
          fill="url(#rb-lid)"
        />
        <path d="M102 108 H218" stroke="#3d4d69" strokeWidth="1.2" />

        {/* sensor dome */}
        <ellipse cx="160" cy="76" rx="36" ry="10" fill="#2b3a55" />
        <ellipse cx="160" cy="71" rx="21" ry="7" fill="#405577" />
        <circle cx="160" cy="67" r="5.5" fill="#2f56a6" />
        <circle cx="160" cy="67" r="2.2" fill="#a9c2ea" />

        {/* front details */}
        <rect x="118" y="119" width="18" height="4" rx="2" fill="#c5cdda" />
        <rect x="142" y="119" width="18" height="4" rx="2" fill="#c5cdda" />
        <rect x="166" y="119" width="18" height="4" rx="2" fill="#c5cdda" />
        <rect x="96" y="132" width="128" height="3" rx="1.5" fill="#2f56a6" />
        <text
          x="160"
          y="151"
          textAnchor="middle"
          fontFamily="Inter Variable, Inter, sans-serif"
          fontSize="12"
          fontWeight="600"
          letterSpacing="5"
          fill="#2f56a6"
        >
          AION
        </text>

        {/* wheels */}
        <rect x="74" y="158" width="44" height="21" rx="10.5" fill="url(#rb-wheel)" />
        <rect x="202" y="158" width="44" height="21" rx="10.5" fill="url(#rb-wheel)" />
        <rect x="82" y="165" width="28" height="7" rx="3.5" fill="#4a5468" />
        <rect x="210" y="165" width="28" height="7" rx="3.5" fill="#4a5468" />

        {/* rim light */}
        <path d="M72 140 C78 116 94 100 120 93" stroke="#ffffff" strokeWidth="6" strokeLinecap="round" opacity="0.6" />
        <path d="M248 140 C244 122 234 108 218 99" stroke="#c7d4ea" strokeWidth="3" strokeLinecap="round" opacity="0.5" />
      </g>
    </svg>
  );
}
