/**
 * 审计智能体吉祥物：戴眼镜的机器人，头顶信号天线，手持带对勾的审计底稿。
 * 动效（眨眼、天线脉冲、对勾跳动）由 widget.css 中的类控制，遵循 prefers-reduced-motion。
 */
export function Mascot() {
  return (
    <svg className="kb-mascot" viewBox="0 0 64 64" role="img" aria-hidden="true" focusable="false">
      {/* 天线 */}
      <line x1="32" y1="15.5" x2="32" y2="8.5" stroke="#bfdbfe" strokeWidth="2" strokeLinecap="round" />
      <circle className="kb-mascot-bulb" cx="32" cy="7.5" r="3" fill="#fbbf24" />

      {/* 头部 */}
      <rect x="13" y="15" width="38" height="27" rx="11" fill="#ffffff" stroke="#dbeafe" strokeWidth="1" />

      {/* 审计员眼镜 */}
      <g stroke="#1e40af" strokeWidth="1.6" fill="none" strokeLinecap="round">
        <circle cx="24" cy="28.5" r="6.2" />
        <circle cx="40" cy="28.5" r="6.2" />
        <line x1="30.2" y1="28.5" x2="33.8" y2="28.5" />
        <line x1="17.9" y1="26.8" x2="14.4" y2="24.4" />
        <line x1="46.1" y1="26.8" x2="49.6" y2="24.4" />
      </g>

      {/* 眼睛（眨眼动画） */}
      <g className="kb-mascot-eyes" fill="#0f2a6b">
        <circle className="kb-mascot-eye" cx="24" cy="28.5" r="2.6" />
        <circle className="kb-mascot-eye" cx="40" cy="28.5" r="2.6" />
      </g>

      {/* 微笑 */}
      <path
        d="M27.5 37.2 Q32 40.2 36.5 37.2"
        fill="none"
        stroke="#1e40af"
        strokeWidth="1.6"
        strokeLinecap="round"
      />

      {/* 审计底稿 */}
      <rect x="23" y="44" width="18" height="15" rx="2.5" fill="#ffffff" stroke="#dbeafe" strokeWidth="1" />
      <line x1="26.5" y1="48.4" x2="37.5" y2="48.4" stroke="#93c5fd" strokeWidth="1.4" strokeLinecap="round" />
      <line x1="26.5" y1="51.8" x2="37.5" y2="51.8" stroke="#93c5fd" strokeWidth="1.4" strokeLinecap="round" />
      <line x1="26.5" y1="55.2" x2="33" y2="55.2" stroke="#93c5fd" strokeWidth="1.4" strokeLinecap="round" />

      {/* 对勾徽章（跳动动画） */}
      <circle className="kb-mascot-check" cx="41" cy="57.6" r="5.4" fill="#22c55e" stroke="#ffffff" strokeWidth="1.4" />
      <path
        d="M38.7 57.7 L40.4 59.4 L43.4 56.2"
        fill="none"
        stroke="#ffffff"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />

      {/* 手持底稿的小手 */}
      <circle cx="21.5" cy="47.5" r="3.2" fill="#ffffff" stroke="#dbeafe" strokeWidth="1" />
      <circle cx="42.5" cy="47.5" r="3.2" fill="#ffffff" stroke="#dbeafe" strokeWidth="1" />
    </svg>
  );
}
