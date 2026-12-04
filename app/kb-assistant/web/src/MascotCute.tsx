/**
 * 审计智能体吉祥物（卡通款）：大头圆脸、高光大眼睛、腮红、ω 嘴、挥手的胖胖机器人，
 * 头顶天线和星光点缀。动效由 widget.css 中 kb-cute-* 类控制，遵循 prefers-reduced-motion。
 */
export function MascotCute() {
  return (
    <svg className="kb-mascot kb-mascot-cute" viewBox="0 0 64 64" role="img" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="kbCuteBody" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#eaf3ff" />
          <stop offset="1" stopColor="#cfe3ff" />
        </linearGradient>
      </defs>

      {/* 星光 */}
      <path
        className="kb-cute-sparkle"
        d="M18.6 4.6 L19.5 7.3 L22.2 8.2 L19.5 9.1 L18.6 11.8 L17.7 9.1 L15 8.2 L17.7 7.3 Z"
        fill="#fde68a"
      />

      {/* 天线 */}
      <line x1="32" y1="12.5" x2="32" y2="7.8" stroke="#bfdbfe" strokeWidth="2" strokeLinecap="round" />
      <circle className="kb-cute-bulb" cx="32" cy="6.6" r="2.8" fill="#fbbf24" />

      {/* 小脚 */}
      <rect x="25.4" y="55.4" width="5.2" height="4.6" rx="2.3" fill="#dbeafe" stroke="#bfdbfe" strokeWidth="0.8" />
      <rect x="33.4" y="55.4" width="5.2" height="4.6" rx="2.3" fill="#dbeafe" stroke="#bfdbfe" strokeWidth="0.8" />

      {/* 身体 */}
      <rect x="23" y="42.6" width="18" height="14.8" rx="7.2" fill="url(#kbCuteBody)" stroke="#bfdbfe" strokeWidth="0.9" />

      {/* 左手（挥手） */}
      <g className="kb-cute-wave">
        <line x1="24.6" y1="48" x2="19" y2="45.4" stroke="#bfdbfe" strokeWidth="3.4" strokeLinecap="round" />
        <circle cx="17.8" cy="45.2" r="2.9" fill="#ffffff" stroke="#bfdbfe" strokeWidth="1" />
      </g>

      {/* 右手 + 对勾徽章 */}
      <line x1="39.4" y1="48" x2="45.4" y2="49.6" stroke="#bfdbfe" strokeWidth="3.4" strokeLinecap="round" />
      <circle cx="46.4" cy="50" r="2.9" fill="#ffffff" stroke="#bfdbfe" strokeWidth="1" />
      <g className="kb-cute-check">
        <circle cx="47.8" cy="56.6" r="5" fill="#22c55e" stroke="#ffffff" strokeWidth="1.3" />
        <path
          d="M45.7 56.7 L47.3 58.3 L50.1 55.3"
          fill="none"
          stroke="#ffffff"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </g>

      {/* 大脑袋 */}
      <rect x="11" y="10" width="42" height="34" rx="16.5" fill="#ffffff" stroke="#dbeafe" strokeWidth="1" />

      {/* 腮红 */}
      <ellipse cx="16.9" cy="35" rx="2.8" ry="1.9" fill="#fda4af" opacity="0.85" />
      <ellipse cx="47.1" cy="35" rx="2.8" ry="1.9" fill="#fda4af" opacity="0.85" />

      {/* 圆框眼镜 */}
      <g stroke="#3b82f6" strokeWidth="1.7" fill="none" strokeLinecap="round">
        <circle cx="23.5" cy="26.8" r="6.8" />
        <circle cx="40.5" cy="26.8" r="6.8" />
        <line x1="30.3" y1="26.8" x2="33.7" y2="26.8" />
      </g>

      {/* 大眼睛（含高光，整组眨眼） */}
      <g className="kb-cute-eye">
        <circle cx="23.5" cy="26.8" r="5" fill="#16275f" />
        <circle cx="40.5" cy="26.8" r="5" fill="#16275f" />
        <circle cx="21.8" cy="25" r="1.9" fill="#ffffff" />
        <circle cx="38.8" cy="25" r="1.9" fill="#ffffff" />
        <circle cx="25.4" cy="28.6" r="0.9" fill="#ffffff" opacity="0.9" />
        <circle cx="42.4" cy="28.6" r="0.9" fill="#ffffff" opacity="0.9" />
      </g>

      {/* ω 嘴 */}
      <path
        d="M28.4 37.4 Q30.7 39.6 32 37.7 Q33.3 39.6 35.6 37.4"
        fill="none"
        stroke="#1e3a8a"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}
