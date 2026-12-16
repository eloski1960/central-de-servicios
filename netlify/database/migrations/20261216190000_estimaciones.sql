-- Rango orientativo de precio buscado en la web cuando no hay precio de referencia propio.
ALTER TABLE pedidos ADD COLUMN estimacion JSONB;
CREATE TABLE estimaciones (
  clave TEXT PRIMARY KEY,
  datos JSONB,
  creado TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX estimaciones_creado ON estimaciones (creado);
