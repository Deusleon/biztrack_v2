// FILE PATH: frontend/src/components/BrandMark.jsx
/**
 *   variant="white"  – the same logo in white, for the dark sidebar and sign-in
 *   variant="color"  – the coloured logo, for white pages
 *   variant="full"   – the coloured logo
 */
const SOURCES = { white: '/brand-emblem-white.png?v=11', color: '/brand-emblem.png?v=11', full: '/logo-full.png?v=11' };

export default function BrandMark({ className = 'w-12 h-auto', alt = 'BizTrack', variant = 'white' }) {
  return <img src={SOURCES[variant] || SOURCES.white} alt={alt} className={className} draggable={false} />;
}
