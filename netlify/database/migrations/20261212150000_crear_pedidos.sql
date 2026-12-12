CREATE TABLE pedidos (
  id SERIAL PRIMARY KEY,
  token TEXT NOT NULL UNIQUE,
  texto TEXT NOT NULL,
  grupo TEXT,
  servicio TEXT,
  respuestas JSONB NOT NULL DEFAULT '[]',
  cuando TEXT,
  zona TEXT,
  horas NUMERIC,
  precio INTEGER,
  visita BOOLEAN NOT NULL DEFAULT FALSE,
  estado TEXT NOT NULL DEFAULT 'recibido',
  nota TEXT,
  adjuntos JSONB NOT NULL DEFAULT '[]',
  creado TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  actualizado TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX pedidos_creado_idx ON pedidos (creado DESC);
