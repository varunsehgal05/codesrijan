import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import axios from "axios";
import { toast } from "react-hot-toast";
import { API_BASE } from "../lib/utils";
import { useAppStore } from "../lib/store";

export const Route = createFileRoute("/admin/gallery")({ component: AdminGallery });

type GalleryItem = { id: string; title: string; description?: string; mediaUrl: string; mediaType?: string; album?: string; hackathonId?: string };

function AdminGallery() {
  const { currentUser } = useAppStore();
  const [items, setItems] = useState<GalleryItem[]>([]);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [mediaUrl, setMediaUrl] = useState('');
  const [mediaType, setMediaType] = useState<'image' | 'quote'>('image');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);

  const loadGallery = useCallback(async () => {
    setLoading(true);
    try {
      const token = localStorage.getItem('codesrijan_auth_token');
      const { data } = await axios.get(`${API_BASE}/gallery`, { headers: { Authorization: `Bearer ${token}` } });
      setItems(Array.isArray(data) ? data : []);
      setError(false);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void loadGallery(); }, [loadGallery]);

  const handleAdd = async (event: React.FormEvent) => {
    event.preventDefault();
    const normalizedUrl = mediaUrl.trim();
    if (mediaType === 'image') {
      try {
        if (new URL(normalizedUrl).protocol !== 'https:') throw new Error('HTTPS required');
      } catch {
        toast.error('Enter a valid HTTPS image URL.');
        return;
      }
    }
    setSaving(true);
    try {
      const token = localStorage.getItem('codesrijan_auth_token');
      const created = {
        id: `gallery-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        title: title.trim(), description: description.trim(),
        mediaUrl: mediaType === 'quote' ? '' : normalizedUrl,
        mediaType, album: 'CodeSrijan Highlights',
        uploadedBy: currentUser?.id || ''
      };
      await axios.post(`${API_BASE}/gallery`, created, { headers: { Authorization: `Bearer ${token}` } });
      toast.success('Gallery entry published.');
      setTitle(''); setDescription(''); setMediaUrl('');
      await loadGallery();
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Unable to publish gallery entry.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-6 w-full max-w-7xl mx-auto p-4 md:p-8 pb-20">
      <header className="bg-white p-6 brutal-border shadow-[8px_8px_0px_0px_rgba(0,0,0,1)]">
        <h1 className="font-display-lg text-2xl md:text-3xl uppercase text-stark-black">Media gallery</h1>
        <p className="mt-2 font-mono text-xs text-zinc-600">Publish a hosted image or a quote. Image links must use HTTPS. Entries appear on the public Gallery page.</p>
      </header>

      <form onSubmit={handleAdd} className="bg-white p-6 brutal-border shadow-[6px_6px_0px_0px_rgba(0,0,0,1)] grid grid-cols-1 md:grid-cols-2 gap-4">
        <label className="font-mono text-xs font-bold uppercase">Entry type
          <select value={mediaType} onChange={event => setMediaType(event.target.value as 'image' | 'quote')} className="mt-2 w-full border-2 border-black p-3">
            <option value="image">Hosted image</option><option value="quote">Quote card</option>
          </select>
        </label>
        <label className="font-mono text-xs font-bold uppercase">Title
          <input required maxLength={120} value={title} onChange={event => setTitle(event.target.value)} className="mt-2 w-full border-2 border-black p-3" />
        </label>
        {mediaType === 'image' && <label className="md:col-span-2 font-mono text-xs font-bold uppercase">HTTPS image URL
          <input required type="url" maxLength={2048} value={mediaUrl} onChange={event => setMediaUrl(event.target.value)} placeholder="https://…" className="mt-2 w-full border-2 border-black p-3" />
        </label>}
        <label className="md:col-span-2 font-mono text-xs font-bold uppercase">{mediaType === 'quote' ? 'Quote text' : 'Description'}
          <textarea required maxLength={1000} rows={3} value={description} onChange={event => setDescription(event.target.value)} className="mt-2 w-full border-2 border-black p-3" />
        </label>
        <button disabled={saving} type="submit" className="md:col-span-2 bg-stark-black text-white border-2 border-black px-5 py-3 font-bold uppercase disabled:opacity-50">{saving ? 'Publishing…' : 'Publish gallery entry'}</button>
      </form>

      <section aria-label="Published gallery entries" className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-5">
        {loading ? <div role="status" className="col-span-full border-2 border-black bg-white p-8 text-center font-mono">Loading published gallery entries…</div>
          : error ? <div role="alert" className="col-span-full border-2 border-amber-700 bg-amber-50 p-6 font-mono text-sm">Could not load the gallery. Check the connection and retry.</div>
          : items.length === 0 ? <div className="col-span-full border-2 border-black bg-white p-8 text-center font-mono">No gallery entries have been published.</div>
          : items.map(item => <article key={item.id} className="min-w-0 border-2 border-black bg-white p-4 shadow-[4px_4px_0px_0px_rgba(0,0,0,1)]">
            {item.mediaType === 'quote' ? <blockquote className="min-h-40 bg-black p-5 text-white font-bold">“{item.description}”</blockquote> : <img src={item.mediaUrl} alt={item.title} loading="lazy" className="aspect-video w-full object-cover border-2 border-black" />}
            <h2 className="mt-3 font-bold uppercase">{item.title}</h2>
            <p className="mt-1 break-words text-sm text-zinc-600">{item.description}</p>
          </article>)}
      </section>
    </div>
  );
}
