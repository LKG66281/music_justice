import assert from 'node:assert/strict';
import test from 'node:test';
import {
  kovaAlbumToJusticeAlbum,
  kovaArtistToJusticeArtist,
  kovaTrackToJusticeTrack,
  paginateSlice,
  proxyAudioUrl,
  radioStationToJusticeTrack,
} from './trackAdapter.ts';

test('proxyAudioUrl wraps external https media URLs and avoids double proxying', () => {
  const raw = 'https://aac.saavncdn.com/123/test_320.mp4';
  const proxied = proxyAudioUrl(raw);
  assert.equal(proxied, `/api/audio-proxy?url=${encodeURIComponent(raw)}`);
  assert.equal(proxyAudioUrl(proxied), proxied);
  assert.equal(proxyAudioUrl(''), '');
});

test('kovaTrackToJusticeTrack maps direct audio tracks to full proxied playback', () => {
  const track = kovaTrackToJusticeTrack({
    id: 'saavn_abc123',
    title: 'Tum Hi Ho',
    artist: 'Arijit Singh',
    album: 'Aashiqui 2',
    year: 2013,
    durationSec: 262,
    codec: 'AAC',
    bitDepth: 16,
    sampleRateKhz: 44.1,
    bitrateKbps: 320,
    fileSizeBytes: 0,
    coverUrl: 'https://c.saavncdn.com/cover.jpg',
    source: 'backend',
    directFullAudioUrl: 'https://aac.saavncdn.com/123/tumhiho_320.mp4',
    synthPreset: 'solstice',
    addedAt: '2026-01-01T00:00:00.000Z',
  });
  assert.equal(track.providerId, 'jiosaavn');
  assert.equal(track.availability, 'full');
  assert.ok(track.streamUrl?.startsWith('/api/audio-proxy?url='));
  assert.equal(track.artworkUrl, 'https://c.saavncdn.com/cover.jpg');
  assert.equal(track.durationSec, 262);
});

test('kovaTrackToJusticeTrack maps YouTube-only track to embed_only playback', () => {
  const track = kovaTrackToJusticeTrack({
    id: 'yt_dQw4w9WgXcQ',
    title: 'Never Gonna Give You Up',
    artist: 'Rick Astley',
    album: 'Whenever You Need Somebody',
    year: 1987,
    durationSec: 213,
    codec: 'OPUS',
    bitDepth: 16,
    sampleRateKhz: 48,
    fileSizeBytes: 0,
    coverUrl: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
    source: 'youtube',
    youtubeVideoId: 'dQw4w9WgXcQ',
    synthPreset: 'chrome',
    addedAt: '2026-01-01T00:00:00.000Z',
  });
  assert.equal(track.providerId, 'youtube');
  assert.equal(track.availability, 'embed_only');
  assert.equal(track.streamUrl, 'https://www.youtube.com/embed/dQw4w9WgXcQ');
});

test('artist, album, radio, and pagination adapters produce valid Justice shapes', () => {
  const artist = kovaArtistToJusticeArtist({
    id: 'art_1',
    name: 'Shreya Ghoshal',
    imageUrl: 'https://c.saavncdn.com/shreya.jpg',
    genre: 'Bollywood',
    source: 'deezer',
  });
  assert.equal(artist.genres[0], 'Bollywood');

  const album = kovaAlbumToJusticeAlbum({
    id: 'alb_1',
    title: 'Rockstar',
    artist: 'A.R. Rahman',
    year: 2011,
    coverUrl: 'https://c.saavncdn.com/rockstar.jpg',
    trackCount: 14,
    source: 'itunes',
  });
  assert.equal(album.trackCount, 14);

  const radio = radioStationToJusticeTrack({
    stationuuid: 'st-1',
    name: 'Lo-Fi Beats FM',
    url_resolved: 'https://stream.example.com/lofi.mp3',
    tags: 'lofi,chill',
    country: 'India',
    bitrate: 192,
  });
  assert.ok(radio);
  assert.equal(radio.isLive, true);
  assert.equal(radio.providerId, 'radio');

  const httpRadio = radioStationToJusticeTrack({
    stationuuid: 'st-2',
    name: 'Insecure HTTP',
    url_resolved: 'http://insecure.example.com/stream.mp3',
  });
  assert.equal(httpRadio, null);

  const paged = paginateSlice([1, 2, 3, 4, 5], 2, 2);
  assert.deepEqual(paged.items, [3, 4]);
  assert.equal(paged.hasMore, true);
  assert.equal(paged.total, 5);
});
