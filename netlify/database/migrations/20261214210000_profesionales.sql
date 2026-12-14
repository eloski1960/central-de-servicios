ALTER TABLE pedidos ADD COLUMN rubro TEXT;
ALTER TABLE pedidos ADD COLUMN pro_id INTEGER;
ALTER TABLE pedidos ADD COLUMN precio_final INTEGER;

CREATE TABLE profesionales (
  id SERIAL PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  nombre TEXT NOT NULL,
  dni TEXT,
  telefono TEXT,
  matricula TEXT,
  rubros JSONB NOT NULL DEFAULT '[]',
  grupos JSONB NOT NULL DEFAULT '[]',
  zonas JSONB NOT NULL DEFAULT '[]',
  estado TEXT NOT NULL DEFAULT 'pendiente',
  creado TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE sesiones (
  hash TEXT PRIMARY KEY,
  pro_id INTEGER NOT NULL REFERENCES profesionales(id) ON DELETE CASCADE,
  creado TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE ofertas (
  id SERIAL PRIMARY KEY,
  pedido_id INTEGER NOT NULL REFERENCES pedidos(id) ON DELETE CASCADE,
  pro_id INTEGER NOT NULL REFERENCES profesionales(id) ON DELETE CASCADE,
  monto INTEGER NOT NULL,
  mensaje TEXT,
  creado TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (pedido_id, pro_id)
);

CREATE TABLE mensajes (
  id SERIAL PRIMARY KEY,
  oferta_id INTEGER NOT NULL REFERENCES ofertas(id) ON DELETE CASCADE,
  autor TEXT NOT NULL,
  texto TEXT NOT NULL,
  creado TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX mensajes_oferta_idx ON mensajes (oferta_id, id);
CREATE INDEX ofertas_pedido_idx ON ofertas (pedido_id);
