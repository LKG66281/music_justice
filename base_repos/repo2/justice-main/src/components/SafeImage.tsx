import { Disc3 } from 'lucide-react';
import { useEffect, useState } from 'react';

interface SafeImageProps {
  src?: string;
  alt: string;
  className?: string;
  accentColor?: string;
}

export function SafeImage({ src, alt, className = '', accentColor = 'var(--accent-color)' }: SafeImageProps) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  if (!src || failed) {
    return (
      <div
        className={`flex items-center justify-center bg-[#121217] ${className}`}
        style={{
          backgroundImage: `radial-gradient(circle at 30% 25%, color-mix(in srgb, ${accentColor} 15%, transparent), transparent 70%)`,
        }}
        role="img"
        aria-label={alt}
      >
        <Disc3 className="h-6 w-6 text-[#71717A]" aria-hidden="true" />
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={`object-cover ${className}`}
      loading="lazy"
    />
  );
}
