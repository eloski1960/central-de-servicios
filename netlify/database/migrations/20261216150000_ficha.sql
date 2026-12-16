-- Ficha pública del profesional: presentación, garantía, horario, urgencias, verificaciones, fotos y reseñas.
ALTER TABLE profesionales ADD COLUMN codigo TEXT UNIQUE;
UPDATE profesionales SET codigo = substr(md5(random()::text || id::text), 1, 12) WHERE codigo IS NULL;
ALTER TABLE profesionales ALTER COLUMN codigo SET DEFAULT substr(md5(random()::text || clock_timestamp()::text), 1, 12);
ALTER TABLE profesionales ALTER COLUMN codigo SET NOT NULL;
ALTER TABLE profesionales ADD COLUMN sobre TEXT;
ALTER TABLE profesionales ADD COLUMN garantia TEXT;
ALTER TABLE profesionales ADD COLUMN horario TEXT;
ALTER TABLE profesionales ADD COLUMN urgencias BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE profesionales ADD COLUMN verif JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE TABLE fotos (
  id SERIAL PRIMARY KEY,
  pro_id INTEGER NOT NULL REFERENCES profesionales(id) ON DELETE CASCADE,
  fid TEXT NOT NULL,
  tipo TEXT NOT NULL CHECK (tipo IN ('perfil', 'trabajo')),
  type TEXT NOT NULL,
  size INTEGER NOT NULL,
  estado TEXT NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente', 'aprobada', 'rechazada')),
  creado TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX fotos_pro ON fotos (pro_id, tipo, estado);

CREATE TABLE resenas (
  id SERIAL PRIMARY KEY,
  pedido_id INTEGER NOT NULL UNIQUE REFERENCES pedidos(id) ON DELETE CASCADE,
  pro_id INTEGER NOT NULL REFERENCES profesionales(id) ON DELETE CASCADE,
  estrellas INTEGER NOT NULL CHECK (estrellas BETWEEN 1 AND 5),
  texto TEXT,
  oculta BOOLEAN NOT NULL DEFAULT FALSE,
  creado TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX resenas_pro ON resenas (pro_id, oculta);
