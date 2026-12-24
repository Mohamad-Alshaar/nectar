import { useState } from 'react';
import { ImagePlus } from 'lucide-react';

interface Props {
  src: string;
  alt: string;
  className?: string;
  imgClassName?: string;
  fallbackBg?: string;
  fallbackLabel?: string;
  darkFallback?: boolean;
  /** Melts pure-white studio cutout backgrounds smoothly into tinted card backdrops. */
  blendCutout?: boolean;
  eager?: boolean;
}

export function SmartImage({
  src,
  alt,
  className = '',
  imgClassName = 'object-contain',
  fallbackBg = 'bg-[#f1f4ea]',
  fallbackLabel,
  darkFallback = false,
  blendCutout = false,
  eager = false,
}: Props) {
  const [failed, setFailed] = useState(false);
  const fileName = src.split('/').pop() ?? '';

  if (failed) {
    return (
      <div
        className={`flex flex-col items-center justify-center text-center p-4 ${fallbackBg} ${className}`}
      >
        <div
          className={`w-11 h-11 rounded-2xl flex items-center justify-center mb-2 ${
            darkFallback ? 'bg-white/20 text-white' : 'bg-white text-[#4f9612] shadow-sm'
          }`}
        >
          <ImagePlus className="w-5 h-5" />
        </div>
        <div
          className={`text-xs font-extrabold ${
            darkFallback ? 'text-white' : 'text-[#173a1f]'
          }`}
        >
          {fallbackLabel || alt}
        </div>
        <div
          dir="ltr"
          className={`mt-1 text-[10px] font-mono px-2 py-0.5 rounded-full ${
            darkFallback ? 'bg-black/20 text-white/90' : 'bg-white/80 text-[#5b695c]'
          }`}
        >
          public/images/{fileName}
        </div>
      </div>
    );
  }

  return (
    <div className={`overflow-hidden ${fallbackBg} ${className}`}>
      <img
        src={src}
        alt={alt}
        loading={eager ? 'eager' : 'lazy'}
        onError={() => setFailed(true)}
        className={`w-full h-full ${imgClassName} ${blendCutout ? 'mix-blend-multiply' : ''}`}
      />
    </div>
  );
}
