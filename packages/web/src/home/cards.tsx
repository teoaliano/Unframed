import { Ellipsis } from "lucide-react";
import { useState, type CSSProperties, type DragEvent, type ReactNode } from "react";
import { Button, InlineButton } from "~/components/ui/button";
import { cn } from "~/lib/utils";

const motion = (hover: boolean) => cn("transition-transform ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none", hover ? "duration-260" : "duration-180");

export interface HomeImage {
  readonly preview: string;
  readonly full: string;
}

const Picture = ({ image, className, placeholder }: { readonly image: HomeImage; readonly className: string; readonly placeholder?: string }) => {
  const [broken, setBroken] = useState(false);
  const [loaded, setLoaded] = useState(false);
  return (
    <img
      src={broken ? image.full : image.preview}
      alt=""
      loading="lazy"
      decoding="async"
      draggable={false}
      className={cn(className, !loaded && placeholder)}
      onLoad={() => setLoaded(true)}
      onError={() => setBroken(true)}
    />
  );
};

const seeded = (seed: string) => {
  let h = 2166136261;
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    h ^= h >>> 16;
    return ((h >>> 0) / 4294967295) * 2 - 1;
  };
};

export const FolderVisual = ({ papers, seed, hover }: { readonly papers: ReadonlyArray<HomeImage>; readonly seed: string; readonly hover: boolean }) => {
  const random = seeded(seed);
  const lift = hover ? 1 : 0;
  return (
    <div className="relative aspect-5/4 perspective-[900px]">
      <div className="absolute inset-x-0 top-[11%] bottom-0 rounded-xl bg-(--home-folder-back) shadow-xl shadow-(color:--home-folder-shadow)">
        <div className="absolute bottom-full left-0 -mb-px h-[12.4%] w-[36%] rounded-t-xl bg-(--home-folder-back) [clip-path:polygon(0_0,82%_0,100%_100%,0_100%)]" />
      </div>
      {papers.map((image, index) => {
        const offset = index - (papers.length - 1) / 2;
        const tilt = random() * 13.5 * (1 + lift * 0.6);
        return (
          <span
            key={image.full}
            data-slot="home-folder-paper"
            className={cn("absolute top-[20%] left-[12%] block h-[58%] w-[76%] overflow-hidden rounded-sm bg-(--home-folder-paper-surface) shadow-md shadow-(color:--home-folder-paper-shadow)", motion(hover))}
            style={{ transform: `translateX(${offset * 11}%) translateY(${-lift * 16 - offset * offset * 3}%) rotate(${tilt}deg)` }}
          >
            <Picture image={image} className="block size-full object-cover" />
          </span>
        );
      })}
      <div
        className={cn(
          "absolute inset-x-0 bottom-0 h-[64%] origin-bottom rounded-xl bg-linear-to-b from-(--home-folder-highlight) via-(--home-folder-front) via-14% to-(--home-folder-front) shadow-[inset_0_1px_0_var(--home-folder-gloss)]",
          motion(hover),
        )}
        style={{ transform: `rotateX(${-lift * 31}deg)` }}
      >
        <div className="absolute inset-0 rounded-[inherit] bg-linear-160 from-(--home-folder-gloss) to-transparent to-45% opacity-60" />
      </div>
    </div>
  );
};

export const PolaroidVisual = ({ images, seed, hover }: { readonly images: ReadonlyArray<HomeImage>; readonly seed: string; readonly hover: boolean }) => {
  const random = seeded(seed);
  const lift = hover ? 1 : 0;
  const spread = 1 + lift * 0.7;
  const prints = [2, 1, 0].map((index) => ({ index, x: random(), y: random(), turn: random() }));
  return (
    <div className="relative aspect-5/4">
      {prints.map(({ index, x, y, turn }) => {
        const top = index === 0 ? 1 : 0;
        const image = images[index] ?? images[0];
        return (
          <div
            key={index}
            data-slot="home-print"
            className={cn("absolute top-1/2 left-1/2 w-[54%] rounded-xs bg-(--home-polaroid-paper) px-[5%] pt-[5%] shadow-lg shadow-(color:--home-polaroid-shadow) ring-1 ring-(--home-polaroid-edge)", motion(hover))}
            style={{
              transform: `translate(-50%, -50%) translate(${x * spread * 14}px, ${y * spread * 7 - top * lift * 10}px) rotate(${turn * spread * 7 * (1 - top * lift * 0.8)}deg) scale(${1 + top * lift * 0.03})`,
            }}
          >
            {image === undefined ? (
              <div className="aspect-square bg-(--home-polaroid-placeholder)" />
            ) : (
              <Picture image={image} className="block aspect-square w-full object-cover" placeholder="bg-(--home-polaroid-placeholder)" />
            )}
            <div className="aspect-5/1" />
          </div>
        );
      })}
    </div>
  );
};

export interface CardDrop {
  readonly onDragOver: (event: DragEvent<HTMLDivElement>) => void;
  readonly onDragLeave: (event: DragEvent<HTMLDivElement>) => void;
  readonly onDrop: (event: DragEvent<HTMLDivElement>) => void;
}

export const HomeCard = ({
  kind,
  name,
  title,
  dot,
  chip,
  sub,
  editing,
  dropping,
  visual,
  toolbar,
  onOpen,
  onEdit,
  onDragStart,
  onDragEnd,
  drop,
  style,
}: {
  readonly kind: "folder" | "project";
  readonly name: string;
  readonly title: string;
  readonly dot?: ReactNode;
  readonly chip: string;
  readonly sub?: string | undefined;
  readonly editing: boolean;
  readonly dropping?: boolean;
  readonly visual: (hover: boolean) => ReactNode;
  readonly toolbar?: ReactNode;
  readonly onOpen: () => void;
  readonly onEdit: () => void;
  readonly onDragStart?: (event: DragEvent<HTMLDivElement>) => void;
  readonly onDragEnd?: () => void;
  readonly drop?: CardDrop;
  readonly style?: CSSProperties | undefined;
}) => {
  const [hover, setHover] = useState(false);
  return (
    <div
      data-home-card={kind}
      data-name={name}
      data-editing={editing ? "true" : undefined}
      className="group relative select-none"
      style={style}
      draggable={onDragStart !== undefined && !editing}
      onPointerEnter={() => setHover(true)}
      onPointerLeave={() => setHover(false)}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      {...drop}
    >
      <InlineButton aria-label={`Open ${title}`} onClick={onOpen} className="block w-full">
        <span
          className={cn(
            "block rounded-xl outline-offset-8",
            editing && "outline-2 outline-(--home-card-editing-outline)",
            dropping === true && "outline-2 outline-(--home-card-drop-outline) outline-dashed",
          )}
        >
          {visual(hover || editing)}
        </span>
      </InlineButton>
      <span
        className={cn(
          "absolute top-0.5 right-0.5 z-10 flex opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 motion-reduce:transition-none",
          editing && "opacity-100",
        )}
      >
        <Button variant="outline" size="icon-xs" aria-label={`Rename ${title}`} data-home-edit={name} onClick={onEdit}>
          <span aria-hidden className="absolute -inset-2" />
          <Ellipsis aria-hidden />
        </Button>
      </span>
      <div className="relative mt-3.5">
        <div className={cn("flex min-w-0 items-center justify-center gap-2 ps-2 text-sm font-medium text-(--home-card-name)", editing && "invisible")} onDoubleClick={onEdit}>
          {dot}
          <span data-slot="home-card-name" title={title} className="line-clamp-2 min-w-0 pe-2 text-center wrap-anywhere">
            {title}
          </span>
        </div>
        {toolbar !== undefined && <div className="absolute top-1/2 left-1/2 z-20 -translate-x-1/2 -translate-y-1/2">{toolbar}</div>}
      </div>
      <div className={cn("mt-1.5 flex min-w-0 items-center justify-center gap-2 text-xs whitespace-nowrap text-(--home-card-meta)", editing && "invisible")}>
        <span data-slot="home-card-chip" className="shrink-0 rounded-full border border-(--home-card-chip-border) bg-(--home-card-chip-surface) px-2 py-0.5 text-2xs leading-none font-semibold text-(--home-card-chip-foreground)">
          {chip}
        </span>
        {sub !== undefined && <span className="truncate">{sub}</span>}
      </div>
    </div>
  );
};

export const FolderDot = ({ color, className }: { readonly color: string | undefined; readonly className?: string }) => (
  <span
    aria-hidden
    data-slot="home-folder-dot"
    data-color={color ?? ""}
    className={cn("block size-2.5 shrink-0 rounded-full border-2 border-(--home-card-dot-default)", className)}
    style={color === undefined ? undefined : { borderColor: color }}
  />
);
