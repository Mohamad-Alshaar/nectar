import { useEffect, useState } from 'react';
import { STATIC_IMAGES } from '../lib/media';

interface Props {
  onDone: () => void;
}

/**
 * Crisp ~1.3s Boost-style opening curtain animation.
 * Plays once on fresh page load, then slides smoothly upward to reveal the hero.
 */
export function IntroSplash({ onDone }: Props) {
  const [exiting, setExiting] = useState(false);

  useEffect(() => {
    const t1 = window.setTimeout(() => setExiting(true), 1150);
    const t2 = window.setTimeout(() => onDone(), 1820);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [onDone]);

  return (
    <div
      className={`fixed inset-0 z-[100] flex flex-col items-center justify-center bg-[#6ec425] overflow-hidden ${
        exiting ? 'anim-curtain-exit pointer-events-none' : ''
      }`}
    >
      {/* Playful solid fruit-inspired circles in background */}
      <div className="absolute -top-24 -right-24 w-72 h-72 rounded-full bg-[#ffd000]/45 anim-float" />
      <div className="absolute -bottom-28 -left-20 w-80 h-80 rounded-full bg-[#ff6b00]/30 anim-float" style={{ animationDelay: '0.6s' }} />
      <div className="absolute top-1/4 left-12 w-16 h-16 rounded-full bg-[#ec2a6e]/40 anim-float" style={{ animationDelay: '0.3s' }} />

      <div className="relative flex flex-col items-center gap-5 px-6 text-center">
        <div className="w-24 h-24 rounded-[2rem] bg-white shadow-[0_8px_0_#4a8d11] flex items-center justify-center anim-pop-in">
          <img
            src={STATIC_IMAGES.icon}
            alt="نكتار"
            className="w-16 h-16 rounded-2xl"
          />
        </div>

        <div className="space-y-1.5 anim-rise" style={{ animationDelay: '0.16s' }}>
          <div className="font-display font-black text-5xl sm:text-6xl text-[#112613] tracking-tight">
            نكتار<span className="text-white">.</span>
          </div>
          <div className="inline-block px-4 py-1 rounded-full bg-[#173a1f] text-[#ffd000] text-xs font-extrabold">
            طازج على مزاجك كل يوم
          </div>
        </div>

        {/* Crisp loading bar */}
        <div className="w-48 h-2 rounded-full bg-[#173a1f]/20 overflow-hidden mt-2">
          <div className="h-full rounded-full bg-[#173a1f] anim-progress" />
        </div>
      </div>

      {/* Curved bottom edge like a juice wave */}
      <svg
        viewBox="0 0 1440 90"
        preserveAspectRatio="none"
        className="absolute bottom-0 inset-x-0 w-full h-14 text-[#fafbf7] fill-current"
      >
        <path d="M0,45 C360,95 1080,-10 1440,50 L1440,90 L0,90 Z" />
      </svg>
    </div>
  );
}
