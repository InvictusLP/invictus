import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/cn';
import { logoSrcOf } from '@/lib/origins.mjs';

// `aspect-square` keeps it a circle wherever a flex parent would stretch one side (avatars were
// not quite round).
const logoVariants = cva(
  'relative inline-flex aspect-square shrink-0 items-center justify-center overflow-hidden bg-raised align-middle',
  {
    variants: {
      // A token is a circle. A chain is a small rounded square, so the two cannot be confused (DESIGN.md 6).
      shape: { circle: 'rounded-full', square: 'rounded-tag' },
      size: {
        12: 'size-3 text-caps',
        14: 'size-3.5 text-caps',
        16: 'size-4 text-caps',
        20: 'size-5 text-caps',
        22: 'size-5.5 text-meta',
        28: 'size-7 text-num',
        32: 'size-8 text-num',
      },
    },
    defaultVariants: { shape: 'circle', size: 28 },
  },
);

type LogoProps = VariantProps<typeof logoVariants> & { name: string; src: string | null; className?: string };

/**
 * The logo of a token, chain or protocol. When there is none it is a neutral shape with the first letter of the
 * name: never another item's logo.
 */
export function Logo({ name, src, shape, size, className }: LogoProps) {
  const pixels = size ?? 28;
  const logoSrc = logoSrcOf(src, process.env.NEXT_PUBLIC_LOGO_ORIGIN, process.env.NEXT_PUBLIC_SITE_ORIGIN);
  return (
    <span className={cn(logoVariants({ shape, size }), !logoSrc && 'inset-ring inset-ring-line', className)}>
      {logoSrc ? (
        // Static export with a validated URL and fixed dimensions. Keep icons behind the list request.
        // biome-ignore lint/performance/noImgElement: the static export has no image optimizer.
        <img
          decoding="async"
          fetchPriority="low"
          loading="lazy"
          src={logoSrc}
          alt=""
          width={pixels}
          height={pixels}
          className="size-full object-cover"
        />
      ) : (
        // Its own font and a line as tall as the letter, so the capital sits in the middle of the shape whatever the
        // text around it (the letter sat low); a faint ring draws the edge on a dark field.
        <span aria-hidden className="font-sans font-semibold text-fg-soft uppercase leading-none">
          {name.slice(0, 1)}
        </span>
      )}
      <span className="sr-only">{name}</span>
    </span>
  );
}
