// Funzione serverless su Vercel: fa da ponte verso TMDB senza esporre la chiave.
// La chiave va in Vercel > Settings > Environment Variables con il nome TMDB_TOKEN
// (il "API Read Access Token" di TMDB, quello lungo).
//
// Chiamate ammesse dall'app:
//   /api/tmdb?op=search&q=stranger things
//   /api/tmdb?op=details&id=66732
//   /api/tmdb?op=season&id=66732&s=1

const BASE = 'https://api.themoviedb.org/3';

module.exports = async (req, res) => {
  const token = process.env.TMDB_TOKEN;
  if (!token) return res.status(500).json({ error: 'TMDB_TOKEN mancante nelle variabili di Vercel' });

  const { op, q, id } = req.query || {};
  const headers = { Authorization: `Bearer ${token}`, accept: 'application/json' };
  const get = async (path) => {
    const r = await fetch(`${BASE}${path}`, { headers });
    if (!r.ok) throw new Error(`TMDB ${r.status}`);
    return r.json();
  };

  try {
    if (op === 'search') {
      const query = String(q || '').trim().slice(0, 100);
      if (!query) return res.status(400).json({ error: 'query vuota' });
      const data = await get(`/search/tv?language=it-IT&include_adult=false&query=${encodeURIComponent(query)}`);
      const results = (data.results || []).slice(0, 8).map((s) => ({
        id: s.id,
        title: s.name,
        original: s.original_name,
        year: (s.first_air_date || '').slice(0, 4),
        poster: s.poster_path,
      }));
      res.setHeader('Cache-Control', 's-maxage=3600');
      return res.status(200).json({ results });
    }

    if (op === 'details') {
      const tvId = parseInt(id, 10);
      if (!tvId) return res.status(400).json({ error: 'id non valido' });
      const [d, prov] = await Promise.all([
        get(`/tv/${tvId}?language=it-IT`),
        get(`/tv/${tvId}/watch/providers`).catch(() => ({})),
      ]);
      // Solo episodi già usciti: ci si ferma all'ultimo episodio andato in onda.
      // Es. stagione da 10 episodi di cui ne sono usciti 7 → per quella stagione conta 7.
      const last = d.last_episode_to_air;
      const seasons = !last ? [] : (d.seasons || [])
        .filter((s) => s.season_number > 0 && s.season_number <= last.season_number)
        .sort((a, b) => a.season_number - b.season_number)
        .map((s) => (s.season_number === last.season_number
          ? Math.max(last.episode_number || 0, 0)
          : s.episode_count))
        .filter((n) => n > 0);
      const nx = d.next_episode_to_air;
      const it = prov?.results?.IT || {};
      const platform = (it.flatrate || it.free || it.ads || [])[0]?.provider_name || '';
      // Cache breve: i nuovi episodi devono comparire in giornata.
      res.setHeader('Cache-Control', 's-maxage=10800');
      return res.status(200).json({
        id: d.id,
        title: d.name,
        original: d.original_name,
        year: (d.first_air_date || '').slice(0, 4),
        premiere: d.first_air_date || null,
        genre: (d.genres || []).slice(0, 2).map((g) => g.name).join(', '),
        plot: (d.overview || '').slice(0, 400),
        poster: d.poster_path,
        ongoing: !['Ended', 'Canceled'].includes(d.status),
        platform,
        seasons,
        // Prossimo episodio annunciato, se c'è: { season, episode, date }
        next: nx ? { season: nx.season_number, episode: nx.episode_number, date: nx.air_date || null } : null,
      });
    }

    if (op === 'season') {
      // Episodi di una stagione: titolo, riassunto, data, durata, immagine.
      // Se manca il testo in italiano uso quello in inglese.
      const tvId = parseInt(id, 10), n = parseInt(req.query.s, 10);
      if (!tvId || !(n >= 0)) return res.status(400).json({ error: 'parametri non validi' });
      const [it, en] = await Promise.all([
        get(`/tv/${tvId}/season/${n}?language=it-IT`),
        get(`/tv/${tvId}/season/${n}?language=en-US`).catch(() => ({ episodes: [] })),
      ]);
      const enBy = new Map((en.episodes || []).map((e) => [e.episode_number, e]));
      const episodes = (it.episodes || []).map((e) => {
        const alt = enBy.get(e.episode_number) || {};
        const generic = !e.name || /^episodio\s*\d+$/i.test(e.name.trim());
        return {
          n: e.episode_number,
          title: (generic && alt.name) || e.name || `Episodio ${e.episode_number}`,
          plot: e.overview || alt.overview || '',
          date: e.air_date || null,
          runtime: e.runtime || null,
          still: e.still_path || null,
        };
      });
      res.setHeader('Cache-Control', 's-maxage=10800');
      return res.status(200).json({ season: n, name: it.name || `Stagione ${n}`, episodes });
    }

    return res.status(400).json({ error: 'op non valida' });
  } catch (e) {
    return res.status(502).json({ error: String(e.message || e) });
  }
};
