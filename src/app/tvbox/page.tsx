'use client';

import Hls from 'hls.js';
import { FormEvent, useEffect, useRef, useState } from 'react';

type Site = { key: string; name: string };
type Video = { vod_id: string | number; vod_name: string };
type Episode = { name: string; id: string; flag: string };

async function readSpider(params: Record<string, string>) {
  const response = await fetch('/api/tvbox?' + new URLSearchParams(params));
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '读取失败');
  return data;
}

export default function TVBoxPage() {
  const [sites, setSites] = useState<Site[]>([]);
  const [site, setSite] = useState('');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Video[]>([]);
  const [episodes, setEpisodes] = useState<Episode[]>([]);
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const player = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    let cancelled = false;
    readSpider({ action: 'sites' })
      .then((data) => {
        if (cancelled) return;
        const list: Site[] = Array.isArray(data) ? data : data.sites || [];
        setSites(list);
        setSite(list[0]?.key || '');
      })
      .catch((err) => { if (!cancelled) setError(err.message); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    const video = player.current;
    if (!video || !url) return;
    if (/\.m3u8(?:[?#]|$)/i.test(url) && Hls.isSupported() &&
        !video.canPlayType('application/vnd.apple.mpegurl')) {
      const hls = new Hls();
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (data.fatal) setError('此线路无法在浏览器播放');
      });
      hls.loadSource(url);
      hls.attachMedia(video);
      return () => hls.destroy();
    }
    video.src = url;
    return () => {
      video.removeAttribute('src');
      video.load();
    };
  }, [url]);

  const run = async (action: () => Promise<void>) => {
    setError('');
    setLoading(true);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : '请求失败');
    } finally {
      setLoading(false);
    }
  };

  const search = (event: FormEvent) => {
    event.preventDefault();
    setResults([]);
    setEpisodes([]);
    setUrl('');
    void run(async () => {
      const data = await readSpider({ action: 'search', site, value: query.trim() });
      setResults(data.list || []);
      if (!data.list?.length) setError('当前线路没有匹配结果');
    });
  };

  const selectVideo = (video: Video) => run(async () => {
    setEpisodes([]);
    setUrl('');
    const data = await readSpider({ action: 'detail', site, value: String(video.vod_id) });
    const detail = data.list?.[0];
    const flags = String(detail?.vod_play_from || '').split('$$$');
    const list: Episode[] = String(detail?.vod_play_url || '').split('$$$')
      .flatMap((group, index) => group.split('#').flatMap((entry) => {
        const separator = entry.indexOf('$');
        if (separator < 1 || separator === entry.length - 1) return [];
        return [{ name: entry.slice(0, separator), id: entry.slice(separator + 1), flag: flags[index] || '' }];
      }));
    setEpisodes(list);
    if (!list.length) setError('此站点没有返回可识别的集数');
  });

  return (
    <main className='mx-auto max-w-4xl space-y-4 p-5'>
      <h1 className='text-2xl font-semibold'>TVBox</h1>
      <form className='flex flex-wrap gap-2' onSubmit={search}>
        <select aria-label='线路' value={site} disabled={loading} onChange={(event) => {
          setSite(event.target.value); setResults([]); setEpisodes([]); setUrl(''); setError('');
        }} className='rounded border p-2 dark:bg-gray-800'>
          {sites.map((item) => <option key={item.key} value={item.key}>{item.name}</option>)}
        </select>
        <input aria-label='影片名称' value={query} onChange={(event) => setQuery(event.target.value)}
          placeholder='搜索影片' className='rounded border p-2 dark:bg-gray-800' />
        <button disabled={loading || !site || !query.trim()} className='rounded bg-green-700 px-4 py-2 text-white disabled:opacity-50'>
          {loading ? '读取中…' : '搜索'}
        </button>
      </form>
      {error && <p role='status' className='text-sm text-red-600'>{error}</p>}
      <ul className='space-y-2'>
        {results.map((item) => <li key={item.vod_id}>
          <button disabled={loading} className='rounded border p-2 text-left' onClick={() => selectVideo(item)}>{item.vod_name}</button>
        </li>)}
      </ul>
      <div className='flex flex-wrap gap-2'>
        {episodes.map((episode, index) => <button key={index} disabled={loading} className='rounded border p-2' onClick={() => {
          setUrl('');
          void run(async () => {
            const data = await readSpider({ action: 'player', site, value: episode.id, flag: episode.flag });
            setUrl(data.url);
          });
        }}>{episode.flag ? `${episode.flag} · ` : ''}{episode.name}</button>)}
      </div>
      {url && <video ref={player} controls playsInline className='aspect-video w-full rounded bg-black'
        onError={() => setError('浏览器无法播放该线路')} />}
    </main>
  );
}
