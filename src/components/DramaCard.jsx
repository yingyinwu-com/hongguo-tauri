import React, { useEffect, useState } from 'react';
import { Heart, Play, Flame, Copy } from 'lucide-react';
import { inferDramaSource, SOURCE_NAME_MAP } from '../lib/api';
import { getCoverFallbackUrl, isCoverBroken, markCoverBroken, markCoverLoaded } from '../lib/coverCache';
import { parseSeasonInfo } from '../lib/storage';
import ContextMenu from './ContextMenu.jsx';

const SOURCE_DOT_STYLE = {
  hongguo: 'bg-rose-400',
  xifan: 'bg-sky-400',
  hema: 'bg-amber-400',
};

export default function DramaCard({
  drama,
  onSelect,
  isFavorited,
  onToggleFavorite,
  updateBadge = 0,
  sequelHint = '',
}) {
  const source = inferDramaSource(drama);
  const seasonInfo = parseSeasonInfo(drama.series_title);
  const [menu, setMenu] = useState(null);
  const [coverSrc, setCoverSrc] = useState(drama.cover || '');
  const [imgError, setImgError] = useState(() => isCoverBroken(drama.cover));

  useEffect(() => {
    setCoverSrc(drama.cover || '');
    setImgError(isCoverBroken(drama.cover));
  }, [drama.cover]);

  return (
    <>
      <div
        onClick={() => onSelect(drama)}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setMenu({ x: e.clientX, y: e.clientY });
        }}
        className="group flex cursor-pointer flex-col gap-2"
      >
        {/* 无框悬浮海报主体 */}
        <div className="relative aspect-[3/4] w-full overflow-hidden rounded-xl bg-muted ring-1 ring-border/70 shadow-sm transition-all duration-300 ease-out group-hover:-translate-y-1 group-hover:shadow-xl group-hover:shadow-black/25 group-hover:ring-primary/50">
          {coverSrc && !imgError ? (
            <img
              src={coverSrc}
              alt={drama.series_title}
              loading="lazy"
              decoding="async"
              fetchPriority="low"
              referrerPolicy="no-referrer"
              onLoad={() => markCoverLoaded(coverSrc)}
              onError={() => {
                const fb = getCoverFallbackUrl(coverSrc);
                if (fb && fb !== coverSrc && !isCoverBroken(fb)) {
                  setCoverSrc(fb);
                  return;
                }
                markCoverBroken(coverSrc);
                setImgError(true);
              }}
              className="h-full w-full object-cover transition-transform duration-300 ease-out group-hover:scale-[1.06]"
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-muted to-secondary text-xs text-muted-foreground">
              暂无封面
            </div>
          )}

          {/* 左上角：极简磨砂徽章 */}
          <div className="absolute left-2 top-2 flex flex-col items-start gap-1">
            {drama.rank ? (
              <span
                className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-white tabular-nums backdrop-blur-md shadow-sm ${
                  drama.rank <= 3
                    ? 'bg-gradient-to-r from-primary to-orange-400'
                    : 'bg-black/55'
                }`}
              >
                TOP {drama.rank}
              </span>
            ) : null}
            {seasonInfo.explicit && (
              <span className="rounded-md bg-black/60 px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-white tabular-nums backdrop-blur-md shadow-sm">
                第 {seasonInfo.season} 季
              </span>
            )}
            {updateBadge > 0 && (
              <span className="inline-flex items-center rounded-md bg-primary px-1.5 py-0.5 text-[10px] font-semibold text-white tabular-nums shadow-sm">
                +{updateBadge} 集
              </span>
            )}
          </div>

          {/* 右上角：收藏按钮 */}
          {onToggleFavorite && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onToggleFavorite(drama);
              }}
              title={isFavorited ? '取消收藏' : '加入收藏'}
              className={`absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-full backdrop-blur-md transition-all duration-200 ${
                isFavorited
                  ? 'bg-primary text-white opacity-100 shadow-md shadow-primary/30'
                  : 'bg-black/45 text-white/90 opacity-0 hover:bg-black/70 group-hover:opacity-100'
              }`}
            >
              <Heart className={`h-3.5 w-3.5 ${isFavorited ? 'fill-current' : ''}`} />
            </button>
          )}

          {/* 悬停中央磨砂播放键 */}
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/0 transition-colors duration-300 group-hover:bg-black/25">
            <div className="flex h-11 w-11 scale-90 items-center justify-center rounded-full bg-white/90 text-zinc-950 opacity-0 shadow-xl backdrop-blur-md transition-all duration-200 group-hover:scale-100 group-hover:opacity-100">
              <Play className="ml-0.5 h-5 w-5 fill-current" />
            </div>
          </div>

          {/* 底部暗角信息条 */}
          <div className="absolute inset-x-0 bottom-0 flex items-center justify-between gap-1 bg-gradient-to-t from-black/85 via-black/40 to-transparent px-2.5 pb-2 pt-7 text-[10.5px] text-white/95">
            <span className="inline-flex shrink-0 items-center gap-1 rounded bg-white/15 px-1.5 py-0.5 font-medium backdrop-blur-sm">
              <span className={`h-1.5 w-1.5 rounded-full ${SOURCE_DOT_STYLE[source] || 'bg-zinc-300'}`} />
              {SOURCE_NAME_MAP[source] || '短剧'}
            </span>
            {drama.heat ? (
              <span className="flex shrink-0 items-center gap-0.5 font-medium text-amber-300 tabular-nums">
                <Flame className="h-3 w-3" />
                {drama.heat}
              </span>
            ) : (drama.episode_label || drama.episode_count > 0) ? (
              <span className="truncate text-white/85 tabular-nums">
                {drama.episode_label || `共 ${drama.episode_count} 集`}
              </span>
            ) : null}
          </div>
        </div>

        {/* 海报下方极简排版 */}
        <div className="flex flex-col gap-0.5 px-0.5">
          <h3
            title={drama.series_title}
            className="line-clamp-1 text-[13px] font-medium tracking-tight text-foreground transition-colors group-hover:text-primary"
          >
            {drama.series_title}
          </h3>
          {sequelHint ? (
            <p className="truncate text-[11px] font-medium text-amber-500">
              疑似续作：{sequelHint}
            </p>
          ) : (
            <p className="truncate text-[11px] text-muted-foreground">
              {[
                drama.episode_count > 0 ? `${drama.episode_count} 集` : drama.episode_label,
                ...(drama.tags || []).slice(0, 2),
              ]
                .filter(Boolean)
                .join(' · ') || '点击立即播放'}
            </p>
          )}
        </div>
      </div>

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            {
              label: '立即播放',
              icon: Play,
              onClick: () => onSelect(drama),
            },
            ...(onToggleFavorite
              ? [
                  {
                    label: isFavorited ? '取消收藏' : '加入收藏',
                    icon: Heart,
                    onClick: () => onToggleFavorite(drama),
                  },
                ]
              : []),
            { type: 'divider' },
            {
              label: '复制剧名',
              icon: Copy,
              onClick: () => navigator.clipboard?.writeText(drama.series_title || '').catch(() => {}),
            },
          ]}
        />
      )}
    </>
  );
}
