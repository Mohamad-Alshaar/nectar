import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { SmartImage } from './SmartImage';
import { STATIC_IMAGES } from '../lib/media';

interface Props {
  title: string;
  stepLabel: string;
  description: string;
}

export function PlaceholderRolePage({ title, stepLabel, description }: Props) {
  return (
    <div className="min-h-screen bg-[#fafbf7] flex items-center justify-center p-4">
      <div className="max-w-md w-full bg-white border-2 border-[#e2e8d9] rounded-[2rem] p-7 text-center space-y-4 pop-shadow">
        <SmartImage
          src={STATIC_IMAGES.staffBadge}
          alt="نكتار"
          fallbackBg="bg-[#6ec425]"
          darkFallback
          className="mx-auto w-24 h-24 rounded-3xl"
        />
        <div className="inline-block px-3.5 py-1 rounded-full bg-[#fff4e5] border border-[#ff6b00]/30 text-xs font-extrabold text-[#c74d00]">
          {stepLabel}
        </div>
        <h1 className="text-2xl font-black text-[#173a1f]">{title}</h1>
        <p className="text-sm text-[#5b695c] leading-relaxed">{description}</p>
        <Link
          to="/"
          className="inline-flex items-center gap-2 px-5 py-3 rounded-2xl pop-btn-green font-display font-extrabold text-sm"
        >
          <ArrowRight className="w-4 h-4" />
          العودة لتطبيق الزبون
        </Link>
      </div>
    </div>
  );
}
