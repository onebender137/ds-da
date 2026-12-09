# Auto-chart a song from the stereo mix: tracked beats -> smoothed grid -> per-band onsets -> 4-lane Easy/Normal/Hard charts.
import json, sys, librosa, numpy as np
SRC = sys.argv[1]; OUT = sys.argv[2]
sr, hop = 22050, 128
y, _ = librosa.load(SRC, sr=sr, mono=True)
dur = len(y) / sr
_, beats = librosa.beat.beat_track(y=y, sr=sr, hop_length=256, start_bpm=144, tightness=200)
bt = librosa.frames_to_time(beats, sr=sr, hop_length=256)
# smooth the beat times: local linear fit over +-6 beats removes tracker jitter but follows real tempo drift
n = np.arange(len(bt)); sm = np.empty_like(bt)
for i in range(len(bt)):
    a, b = max(0, i - 6), min(len(bt), i + 7)
    p = np.polyfit(n[a:b], bt[a:b], 1); sm[i] = np.polyval(p, i)
print('beat jitter removed: mean |d| %.1f ms' % (np.abs(sm - bt).mean() * 1000))
# extend the grid one beat each side
step0 = sm[1] - sm[0]; step1 = sm[-1] - sm[-2]
grid_beats = np.concatenate([[sm[0] - step0], sm, [sm[-1] + step1]])
# 16th-note slots
slots = []
for i in range(len(grid_beats) - 1):
    t0, t1 = grid_beats[i], grid_beats[i + 1]
    for k in range(4): slots.append((t0 + (t1 - t0) * k / 4, k))   # k: 0 beat, 2 = 8th offbeat, 1/3 = 16ths
S = np.abs(librosa.stft(y, n_fft=2048, hop_length=hop)) ** 2
freqs = librosa.fft_frequencies(sr=sr, n_fft=2048)
def band(lo, hi):
    m = (freqs >= lo) & (freqs < hi)
    e = librosa.onset.onset_strength(S=librosa.power_to_db(S[m]), sr=sr, hop_length=hop, lag=1, max_size=3)
    return e / (np.percentile(e, 99) + 1e-9)
BANDS = {'low': band(30, 180), 'mid': band(180, 900), 'hi': band(900, 4000)}
# brightness for melody lane choice: centroid of the 300-3000 Hz region
m = (freqs >= 300) & (freqs < 3000)
cent = (S[m] * freqs[m, None]).sum(0) / (S[m].sum(0) + 1e-9)
rms = librosa.feature.rms(S=np.sqrt(S), hop_length=hop, frame_length=2048)[0]; rms /= rms.max()
ft = librosa.frames_to_time(np.arange(S.shape[1]), sr=sr, hop_length=hop)
def at(env, t, w=0.03):
    a, b = np.searchsorted(ft, [t - w, t + w]); return float(env[a:b + 1].max()) if b > a else 0.0
rows = []
for t, k in slots:
    if t < 0.15 or t > dur - 0.3: continue
    i = min(len(ft) - 1, np.searchsorted(ft, t))
    rows.append(dict(t=round(float(t), 4), k=k, low=at(BANDS['low'], t), mid=at(BANDS['mid'], t), hi=at(BANDS['hi'], t),
                     loud=float(rms[i]), cent=float(np.median(cent[max(0, i - 2):i + 3]))))
cmed = np.median([r['cent'] for r in rows if r['loud'] > 0.15])
def lane_for(r):
    # 0 = tuba (low), 1 = squeezebox stab (mid), 2/3 = melody low/high
    sc = [r['low'] * 0.85, r['mid'] * 0.85, r['hi'] * 1.15]
    j = int(np.argmax(sc))
    if j < 2: return j, sc[j]
    return (3 if r['cent'] > cmed else 2), sc[2]
def make(level):
    notes, last = [], -9
    for r in rows:
        if r['loud'] < 0.12: continue                      # quiet spots stay empty
        lane, s = lane_for(r)
        if level == 'easy':
            if r['k'] != 0 or s < 0.55: continue
            if r['t'] - last < 0.8: continue
        elif level == 'normal':
            if r['k'] not in (0, 2) or s < 0.62: continue
            if r['t'] - last < 0.2: continue
        else:
            thr = 0.45 if r['k'] in (0, 2) else 0.8           # 16ths only when they really hit
            if s < thr: continue
            if r['t'] - last < 0.1: continue
        notes.append([r['t'], lane]); last = r['t']
        if level == 'hard' and r['k'] == 0 and s > 0.85:     # big downbeats: a two-lane chord
            second = sorted([(r['low'], 0), (r['mid'], 1), (r['hi'], 2 if lane == 3 else 3)], reverse=True)
            for v, l2 in second:
                if l2 != lane and v > 0.7: notes.append([r['t'], l2]); break
    # don't let one lane run forever: a 4th straight note in a lane on a fast run hops to the neighbour melody lane
    run = 0
    for i in range(1, len(notes)):
        if notes[i][1] == notes[i - 1][1] and notes[i][0] - notes[i - 1][0] < 0.25: run += 1
        else: run = 0
        if run >= 3 and notes[i][1] in (2, 3): notes[i][1] = 5 - notes[i][1]; run = 0
    return notes
charts = {lv: make(lv) for lv in ('easy', 'normal', 'hard')}
# global sync: shift every note by the median gap to the nearest real attack in the mix (the beat tracker runs a hair late)
on = librosa.onset.onset_detect(y=y, sr=sr, hop_length=hop, units='time')
allt = np.array([x[0] for c in charts.values() for x in c])
shift = float(np.median([on[np.argmin(np.abs(on - x))] - x for x in allt]))
print('sync shift %+.1f ms' % (shift * 1000))
for c in charts.values():
    for x in c: x[0] = round(x[0] + shift, 4)
grid_beats = grid_beats + shift
for lv, c in charts.items():
    lanes = np.bincount([x[1] for x in c], minlength=4)
    print('%-6s %4d notes  %.2f/s  lanes %s' % (lv, len(c), len(c) / dur, lanes.tolist()))
bpm = 60 / np.median(np.diff(sm))
json.dump({'title': 'The Polka Man Prevails', 'bpm': round(float(bpm), 1), 'dur': round(dur, 2),
           'beats': [round(float(x), 4) for x in grid_beats], 'charts': charts}, open(OUT, 'w'), separators=(',', ':'))
print('bpm %.1f  wrote %s' % (bpm, OUT))
