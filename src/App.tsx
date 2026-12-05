import { useEffect, useRef, useState } from 'react'
import { CircleMarker, MapContainer, Marker, TileLayer, ZoomControl, useMap, useMapEvents } from 'react-leaflet'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import './App.css'

type Spot = {
  id: number
  name: string
  note: string
  lat: number
  lng: number
  depth: number | null
}

type SelectedPoint = {
  lat: number
  lng: number
  depth: number | null
  loading: boolean
}

type DiaryEntry = {
  id: number
  date: string
  species: string
  weight: string
  length: string
  spot: string
  note: string
  photo?: string
}

type Profile = {
  name: string
  email: string
  bio: string
}

const initialSpots: Spot[] = []

function getToday() {
  return new Date().toISOString().slice(0, 10)
}

function formatDiaryDate(date: string) {
  const value = new Date(`${date}T12:00:00`)
  return {
    day: value.getDate(),
    month: value.toLocaleDateString('ru-RU', { month: 'short' }),
  }
}

async function isPointOnLand(lat: number, lng: number): Promise<boolean> {
  const params = new URLSearchParams({
    format: 'jsonv2',
    lat: String(lat),
    lon: String(lng),
    zoom: '19',
    addressdetails: '1',
  })

  try {
    const response = await fetch(`/nominatim/reverse?${params}`)
    if (!response.ok) return false
    const result = await response.json()
    const category = String(result.category ?? '').toLowerCase()
    const type = String(result.type ?? '').toLowerCase()
    const address = result.address ?? {}
    const namedLandCategories = new Set([
      'building',
      'amenity',
      'railway',
      'shop',
      'office',
      'tourism',
      'landuse',
    ])
    if (namedLandCategories.has(category)) return true
    if (
      category === 'highway'
      && (
        Boolean(address.city)
        || Boolean(address.town)
        || Boolean(address.village)
        || Boolean(address.house_number)
      )
    ) return true
    if (category === 'natural' && !['water', 'bay', 'sea', 'strait', 'coastline'].includes(type)) return true
    return false
  } catch {
    return false
  }
}

const spotIcon = (active = false) => L.divIcon({
  className: 'fishmap-div-icon',
  html: `<div class="map-pin ${active ? 'active' : ''}"><span></span></div>`,
  iconSize: [34, 42],
  iconAnchor: [17, 38],
})

function PinIcon({ active = false }: { active?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 22s7-6.1 7-13A7 7 0 1 0 5 9c0 6.9 7 13 7 13Z" fill={active ? '#ffb648' : 'currentColor'} />
      <circle cx="12" cy="9" r="2.4" fill="#fff" />
    </svg>
  )
}

async function getBathymetryDepth(lat: number, lng: number, map: L.Map): Promise<number | null> {
  if (await isPointOnLand(lat, lng)) return -1

  const readWcsPoint = async (coverageId: string) => {
    const wcsParams = new URLSearchParams({
      service: 'WCS',
      version: '2.0.1',
      request: 'GetCoverage',
      coverageId,
      format: 'text/plain',
    })
    wcsParams.append('subset', `Lat(${lat})`)
    wcsParams.append('subset', `Long(${lng})`)

    try {
      const response = await fetch(`/emodnet/wcs?${wcsParams}`)
      if (!response.ok) return null
      const text = await response.text()
      if (!/\b(?:NaN|nodata|null|missing)\b/i.test(text)) {
        const matches = text.match(/[+-]?(?:\d+(?:\.\d*)?|\.\d+)/g)
        const raw = matches ? matches[matches.length - 1] : null
        if (raw != null) {
          const value = Number(raw)
          if (Number.isFinite(value)) {
            return Math.round(value * 10) / 10
          }
        }
      }
    } catch {
      return null
    }
    return null
  }

  const meanValue = await readWcsPoint('emodnet__mean')
  if (meanValue != null) {
    const depth = meanValue < 0 ? Math.abs(meanValue) : meanValue
    return Math.round(depth * 10) / 10
  }

  const bounds = map.getBounds()
  const size = map.getSize()
  const point = map.latLngToContainerPoint([lat, lng])
  const southWest = bounds.getSouthWest()
  const northEast = bounds.getNorthEast()

  const readDepth = async (url: string) => {
    try {
      const response = await fetch(url)
      if (!response.ok) return null
      const data = await response.json()
      const raw = data.features?.[0]?.properties?.Depth
      const depth = typeof raw === 'number' ? raw : Number(raw)
      return Number.isFinite(depth) ? Math.round(depth * 10) / 10 : null
    } catch {
      return null
    }
  }

  const params130 = new URLSearchParams({
    service: 'WMS',
    version: '1.3.0',
    request: 'GetFeatureInfo',
    layers: 'emodnet:mean',
    query_layers: 'emodnet:mean',
    styles: 'atlas_land',
    crs: 'EPSG:4326',
    bbox: `${southWest.lat},${southWest.lng},${northEast.lat},${northEast.lng}`,
    width: String(size.x),
    height: String(size.y),
    i: String(Math.round(point.x)),
    j: String(Math.round(point.y)),
    info_format: 'application/json',
    feature_count: '1',
  })

  const depth130 = await readDepth(`/emodnet/wms?${params130}`)
  if (depth130 != null && depth130 > 0) return depth130

  const params111 = new URLSearchParams({
    service: 'WMS',
    version: '1.1.1',
    request: 'GetFeatureInfo',
    layers: 'emodnet:mean',
    query_layers: 'emodnet:mean',
    styles: 'atlas_land',
    srs: 'EPSG:4326',
    bbox: `${southWest.lng},${southWest.lat},${northEast.lng},${northEast.lat}`,
    width: String(size.x),
    height: String(size.y),
    x: String(Math.round(point.x)),
    y: String(Math.round(point.y)),
    info_format: 'application/json',
    feature_count: '1',
  })

  const depth111 = await readDepth(`/emodnet/wms?${params111}`)
  return depth111 != null && depth111 > 0 ? depth111 : null
}

function MapEvents({
  onSelect,
}: {
  onSelect: (point: SelectedPoint) => void
}) {
  const map = useMap()
  const requestSequence = useRef(0)

  useMapEvents({
    click(event) {
      const request = ++requestSequence.current
      onSelect({ lat: event.latlng.lat, lng: event.latlng.lng, depth: null, loading: true })
      getBathymetryDepth(event.latlng.lat, event.latlng.lng, map).then((depth) => {
        if (request === requestSequence.current) {
          onSelect({ lat: event.latlng.lat, lng: event.latlng.lng, depth, loading: false })
        }
      })
    },
  })

  return null
}

function LocateMap({ point }: { point: { lat: number; lng: number } | null }) {
  const map = useMap()
  useEffect(() => {
    if (point) map.flyTo([point.lat, point.lng], 12, { duration: 1 })
  }, [map, point])
  return null
}

function App() {
  const [activeView, setActiveView] = useState<'map' | 'spots' | 'diary' | 'profile'>('map')
  const [spots, setSpots] = useState<Spot[]>(() => {
    const stored = localStorage.getItem('fishmap-spots-real-v2')
    if (!stored) return initialSpots
    try {
      const parsed = JSON.parse(stored)
      return Array.isArray(parsed) ? parsed : initialSpots
    } catch {
      return initialSpots
    }
  })
  const [selectedPoint, setSelectedPoint] = useState<SelectedPoint>({
    lat: 59.85,
    lng: 29.35,
    depth: null,
    loading: false,
  })
  const [selectedSpot, setSelectedSpot] = useState<Spot | null>(null)
  const [isSaving, setIsSaving] = useState(false)
  const [spotName, setSpotName] = useState('')
  const [spotNote, setSpotNote] = useState('')
  const [gpsStatus, setGpsStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const [gpsMessage, setGpsMessage] = useState('')
  const [userPoint, setUserPoint] = useState<{ lat: number; lng: number } | null>(null)
  const [profile, setProfile] = useState<Profile>(() => {
    try {
      return JSON.parse(localStorage.getItem('fishmap-profile') || '') as Profile
    } catch {
      return { name: 'Иван Рыболов', email: 'ivan@example.ru', bio: 'Люблю рыбалку на Финском заливе' }
    }
  })
  const [diary, setDiary] = useState<DiaryEntry[]>(() => {
    try {
      const stored = JSON.parse(localStorage.getItem('fishmap-diary') || '[]')
      return Array.isArray(stored) ? stored : []
    } catch {
      return []
    }
  })
  const [diaryForm, setDiaryForm] = useState({
    date: getToday(),
    species: '',
    weight: '',
    length: '',
    spot: '',
    note: '',
  })
  const [showDiaryForm, setShowDiaryForm] = useState(false)
  const [editingSpotId, setEditingSpotId] = useState<number | null>(null)
  const [editingSpot, setEditingSpot] = useState({ name: '', note: '' })

  useEffect(() => {
    localStorage.setItem('fishmap-spots-real-v2', JSON.stringify(spots))
  }, [spots])

  useEffect(() => {
    localStorage.setItem('fishmap-profile', JSON.stringify(profile))
  }, [profile])

  useEffect(() => {
    localStorage.setItem('fishmap-diary', JSON.stringify(diary))
  }, [diary])

  const requestGps = () => {
    if (!navigator.geolocation) {
      setGpsStatus('error')
      setGpsMessage('Браузер не поддерживает GPS')
      return
    }
    setGpsStatus('loading')
    setGpsMessage('')
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setUserPoint({ lat: position.coords.latitude, lng: position.coords.longitude })
        setGpsStatus('ready')
        setGpsMessage('')
      },
      (error) => {
        setGpsStatus('error')
        setGpsMessage(
          error.code === 1
            ? 'Разрешите доступ к геолокации в браузере'
            : error.code === 3
              ? 'GPS не ответил вовремя'
              : 'Местоположение сейчас недоступно',
        )
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 },
    )
  }

  const selectSpot = (spot: Spot) => {
    setSelectedSpot(spot)
    setSelectedPoint({ lat: spot.lat, lng: spot.lng, depth: spot.depth, loading: false })
  }

  const saveSpot = () => {
    if (!spotName.trim()) return
    const newSpot: Spot = {
      id: Date.now(),
      name: spotName.trim(),
      note: spotNote.trim() || 'Нет заметки',
      lat: selectedPoint.lat,
      lng: selectedPoint.lng,
      depth: selectedPoint.depth,
    }
    setSpots((items) => [...items, newSpot])
    setSelectedSpot(newSpot)
    setSpotName('')
    setSpotNote('')
    setIsSaving(false)
  }

  const removeSpot = (id: number) => {
    setSpots((items) => items.filter((spot) => spot.id !== id))
    setSelectedSpot(null)
  }

  const startEditingSpot = (spot: Spot) => {
    setEditingSpotId(spot.id)
    setEditingSpot({ name: spot.name, note: spot.note })
  }

  const saveSpotEdit = (id: number) => {
    if (!editingSpot.name.trim()) return
    setSpots((items) => items.map((spot) =>
      spot.id === id
        ? { ...spot, name: editingSpot.name.trim(), note: editingSpot.note.trim() || 'Нет заметки' }
        : spot,
    ))
    setEditingSpotId(null)
  }

  const addDiaryEntry = () => {
    if (!diaryForm.species.trim()) return
    setDiary((items) => [{
      id: Date.now(),
      date: diaryForm.date,
      species: diaryForm.species.trim(),
      weight: diaryForm.weight.trim(),
      length: diaryForm.length.trim(),
      spot: diaryForm.spot.trim(),
      note: diaryForm.note.trim(),
    }, ...items])
    setDiaryForm({
      date: getToday(),
      species: '',
      weight: '',
      length: '',
      spot: '',
      note: '',
    })
    setShowDiaryForm(false)
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark"><span /></div>
          <span>FishMap</span>
        </div>
        <nav aria-label="Основная навигация">
          <button className={activeView === 'map' ? 'nav-item active' : 'nav-item'} onClick={() => setActiveView('map')}>Карта</button>
          <button className={activeView === 'spots' ? 'nav-item active' : 'nav-item'} onClick={() => setActiveView('spots')}>Места</button>
          <button className={activeView === 'diary' ? 'nav-item active' : 'nav-item'} onClick={() => setActiveView('diary')}>Дневник</button>
        </nav>
        <button className="profile-button" aria-label="Профиль" onClick={() => setActiveView('profile')}>
          <span>{profile.name}</span>
          <div className="avatar">{profile.name.trim().charAt(0).toUpperCase() || 'И'}</div>
        </button>
      </header>

      <main className={activeView === 'map' ? 'main-layout' : 'content-layout'}>
        {activeView === 'map' ? (
          <>
        <section className="map-column">
          <div className="map-toolbar">
            <button className={gpsStatus === 'ready' ? 'tool-button active' : 'tool-button'} onClick={requestGps}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2v3M12 19v3M2 12h3M19 12h3" /><circle cx="12" cy="12" r="5" /><circle cx="12" cy="12" r="1" /></svg>
              {gpsStatus === 'loading' ? 'Поиск...' : gpsStatus === 'ready' ? 'GPS включён' : 'Моё местоположение'}
            </button>
            {gpsStatus === 'error' && <span className="gps-error">{gpsMessage}</span>}
          </div>

          <div className="map-wrap">
            <MapContainer
              center={[59.85, 29.35]}
              zoom={9}
              minZoom={3}
              maxZoom={19}
              scrollWheelZoom
              zoomControl={false}
              className="leaflet-map"
            >
              <ZoomControl position="topright" />
              <TileLayer
                attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
                url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
              />
              <MapEvents onSelect={(point) => {
                setSelectedSpot(null)
                setSelectedPoint(point)
              }} />
              <LocateMap point={userPoint} />

              {spots.map((spot) => (
                <Marker
                  key={spot.id}
                  position={[spot.lat, spot.lng]}
                  icon={spotIcon(selectedSpot?.id === spot.id)}
                  eventHandlers={{ click: () => selectSpot(spot) }}
                />
              ))}

              {userPoint && (
                <>
                  <CircleMarker
                    center={userPoint}
                    radius={14}
                    pathOptions={{ color: '#397bd5', fillColor: '#397bd5', fillOpacity: 0.16, weight: 1 }}
                  />
                  <CircleMarker
                    center={userPoint}
                    radius={7}
                    pathOptions={{ color: '#fff', fillColor: '#397bd5', fillOpacity: 1, weight: 3 }}
                  />
                </>
              )}

              {!selectedSpot && (
                <CircleMarker
                  center={[selectedPoint.lat, selectedPoint.lng]}
                  radius={9}
                  pathOptions={{ color: '#fff', fillColor: '#1d6d66', fillOpacity: 1, weight: 3 }}
                />
              )}
            </MapContainer>

            <div className="depth-scale">
              <span>Глубина EMODnet</span>
              <div className="scale-bar" />
              <div className="scale-values"><span>0 м</span><span>20 м</span><span>40 м</span></div>
            </div>
          </div>
        </section>

        <aside className="info-panel">
          {selectedSpot ? (
            <div className="spot-details">
              <div className="panel-heading">
                <div>
                  <span className="eyebrow">Сохранённое место</span>
                  <h2>{selectedSpot.name}</h2>
                </div>
                <button className="icon-button" onClick={() => setSelectedSpot(null)} aria-label="Закрыть">×</button>
              </div>
              <div className="depth-card">
                <span>Глубина в точке</span>
                <strong>{selectedSpot.depth == null ? 'Данных нет' : selectedSpot.depth === -1 ? 'Вы выбрали сушу' : selectedSpot.depth === 0 ? '0 м' : `${selectedSpot.depth} м`}</strong>
              </div>
              <div className="coordinates">
                <span>{selectedSpot.lat.toFixed(5)}° с.ш.</span>
                <span>{selectedSpot.lng.toFixed(5)}° в.д.</span>
              </div>
              <div className="note-block">
                <span>Заметка</span>
                <p>{selectedSpot.note}</p>
              </div>
              <button className="danger-button" onClick={() => removeSpot(selectedSpot.id)}>
                Удалить место
              </button>
            </div>
          ) : (
            <div className="point-details">
              <span className="eyebrow">Выбранная точка</span>
              <h2>
                {selectedPoint.loading
                  ? 'Определяем глубину...'
                  : selectedPoint.depth == null
                    ? 'Данные о глубине отсутствуют'
                    : selectedPoint.depth === -1
                      ? 'Вы выбрали сушу'
                      : selectedPoint.depth === 0
                        ? 'Ориентировочная глубина 0 м'
                        : `Ориентировочная глубина ${selectedPoint.depth} м`}
              </h2>
              <div className="coordinates">
                <span>{selectedPoint.lat.toFixed(5)}° с.ш.</span>
                <span>{selectedPoint.lng.toFixed(5)}° в.д.</span>
              </div>
              {!isSaving ? (
                <button
                  className="save-button"
                  onClick={() => setIsSaving(true)}
                  disabled={selectedPoint.depth === -1}
                >
                  <PinIcon active /> Сохранить место
                </button>
              ) : (
                <div className="save-form">
                  <label>
                    Название
                    <input value={spotName} onChange={(event) => setSpotName(event.target.value)} placeholder="Например, Яма у маяка" autoFocus />
                  </label>
                  <label>
                    Заметка
                    <textarea value={spotNote} onChange={(event) => setSpotNote(event.target.value)} placeholder="Что здесь ловилось?" />
                  </label>
                  <div className="form-actions">
                    <button className="cancel-button" onClick={() => setIsSaving(false)}>Отмена</button>
                    <button className="confirm-button" onClick={saveSpot}>Сохранить</button>
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="saved-list">
            <div className="saved-heading">
              <h3>Мои места</h3>
              <span>{spots.length}</span>
            </div>
            {spots.map((spot) => (
              <button
                key={spot.id}
                className={selectedSpot?.id === spot.id ? 'saved-item active' : 'saved-item'}
                onClick={() => selectSpot(spot)}
              >
                <div className="saved-pin"><PinIcon /></div>
                <div>
                  <strong>{spot.name}</strong>
                  <span>{spot.depth == null ? 'Глубина не задана' : `${spot.depth} м`} · Финский залив</span>
                </div>
              </button>
            ))}
          </div>
        </aside>
          </>
        ) : activeView === 'spots' ? (
          <section className="page-view">
            <div className="page-header">
              <div>
                <span className="eyebrow">Личные точки рыбалки</span>
                <h1>Мои места</h1>
              </div>
              <button className="primary-button" onClick={() => setActiveView('map')}>
                Добавить на карте
              </button>
            </div>

            {spots.length === 0 ? (
              <div className="empty-state">
                <div className="empty-icon">◎</div>
                <h2>Сохранённых мест пока нет</h2>
                <p>Выберите точку на карте и сохраните её вместе с заметкой.</p>
                <button className="primary-button" onClick={() => setActiveView('map')}>Открыть карту</button>
              </div>
            ) : (
              <div className="spots-grid">
                {spots.map((spot) => (
                  <article className="spot-card" key={spot.id}>
                    {editingSpotId === spot.id ? (
                      <div className="edit-spot-form">
                        <label>Название
                          <input value={editingSpot.name} onChange={(event) => setEditingSpot((value) => ({ ...value, name: event.target.value }))} />
                        </label>
                        <label>Заметка
                          <textarea value={editingSpot.note} onChange={(event) => setEditingSpot((value) => ({ ...value, note: event.target.value }))} />
                        </label>
                        <div className="form-actions">
                          <button className="cancel-button" onClick={() => setEditingSpotId(null)}>Отмена</button>
                          <button className="confirm-button" onClick={() => saveSpotEdit(spot.id)}>Сохранить</button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="spot-card-top">
                          <div className="saved-pin large"><PinIcon /></div>
                          <button className="icon-button" onClick={() => removeSpot(spot.id)} aria-label="Удалить место">×</button>
                        </div>
                        <h2>{spot.name}</h2>
                        <p>{spot.note}</p>
                        <div className="spot-card-meta">
                          <span>{spot.depth == null ? 'Глубина не задана' : `${spot.depth} м`}</span>
                          <span>{spot.lat.toFixed(4)}, {spot.lng.toFixed(4)}</span>
                        </div>
                        <div className="card-actions">
                          <button onClick={() => {
                            selectSpot(spot)
                            setActiveView('map')
                          }}>На карте</button>
                          <button onClick={() => startEditingSpot(spot)}>Редактировать</button>
                        </div>
                      </>
                    )}
                  </article>
                ))}
              </div>
            )}
          </section>
        ) : activeView === 'diary' ? (
          <section className="page-view">
            <div className="page-header">
              <div>
                <span className="eyebrow">История улова</span>
                <h1>Дневник рыбалки</h1>
              </div>
              <button className="primary-button" onClick={() => setShowDiaryForm((value) => !value)}>
                {showDiaryForm ? 'Закрыть' : 'Добавить улов'}
              </button>
            </div>

            {showDiaryForm && (
              <div className="diary-form">
                <label>Дата
                  <input type="date" value={diaryForm.date} onChange={(event) => setDiaryForm((value) => ({ ...value, date: event.target.value }))} />
                </label>
                <label>Вид рыбы
                  <input value={diaryForm.species} onChange={(event) => setDiaryForm((value) => ({ ...value, species: event.target.value }))} placeholder="Например, судак" />
                </label>
                <label>Вес, кг
                  <input type="number" min="0" step="0.1" value={diaryForm.weight} onChange={(event) => setDiaryForm((value) => ({ ...value, weight: event.target.value }))} />
                </label>
                <label>Длина, см
                  <input type="number" min="0" value={diaryForm.length} onChange={(event) => setDiaryForm((value) => ({ ...value, length: event.target.value }))} />
                </label>
                <label>Место
                  <input value={diaryForm.spot} onChange={(event) => setDiaryForm((value) => ({ ...value, spot: event.target.value }))} placeholder="Название места" />
                </label>
                <label className="wide-field">Заметка
                  <textarea value={diaryForm.note} onChange={(event) => setDiaryForm((value) => ({ ...value, note: event.target.value }))} placeholder="Особенности ловли, приманка, погода..." />
                </label>
                <button className="confirm-button diary-submit" onClick={addDiaryEntry}>Сохранить улов</button>
              </div>
            )}

            {diary.length === 0 ? (
              <div className="empty-state">
                <div className="empty-icon">🐟</div>
                <h2>Записей об улове пока нет</h2>
                <p>Добавьте первую рыбалку и сохраняйте вес, длину и место.</p>
              </div>
            ) : (
              <div className="diary-list">
                {diary.map((entry) => {
                  const diaryDate = formatDiaryDate(entry.date)
                  return (
                    <article className="diary-card" key={entry.id}>
                      <div className="diary-date">
                        <strong>{diaryDate.day}</strong>
                        <span>{diaryDate.month}</span>
                      </div>
                    <div className="diary-info">
                      <h2>{entry.species}</h2>
                      <p>{entry.spot || 'Место не указано'} · {entry.weight ? `${entry.weight} кг` : 'Вес не указан'} · {entry.length ? `${entry.length} см` : 'Длина не указана'}</p>
                      {entry.note && <span>{entry.note}</span>}
                    </div>
                    <button className="icon-button" onClick={() => setDiary((items) => items.filter((item) => item.id !== entry.id))} aria-label="Удалить запись">×</button>
                  </article>
                  )
                })}
              </div>
            )}
          </section>
        ) : (
          <section className="page-view profile-view">
            <div className="profile-header-card">
              <div className="profile-avatar">{profile.name.trim().charAt(0).toUpperCase() || 'И'}</div>
              <div>
                <span className="eyebrow">Профиль рыболова</span>
                <h1>{profile.name || 'Имя не указано'}</h1>
              </div>
            </div>
            <div className="profile-stats">
              <div><strong>{spots.length}</strong><span>Мест</span></div>
              <div><strong>{diary.length}</strong><span>Записей улова</span></div>
            </div>
            <div className="profile-form">
              <label>Имя
                <input value={profile.name} onChange={(event) => setProfile((value) => ({ ...value, name: event.target.value }))} />
              </label>
              <label>Email
                <input type="email" value={profile.email} onChange={(event) => setProfile((value) => ({ ...value, email: event.target.value }))} />
              </label>
              <label>О себе
                <textarea value={profile.bio} onChange={(event) => setProfile((value) => ({ ...value, bio: event.target.value }))} />
              </label>
              <div className="saved-status">Изменения сохраняются автоматически</div>
            </div>
          </section>
        )}
      </main>
    </div>
  )
}

export default App
