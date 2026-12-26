-- Etapa 3: cobro con Mercado Pago, retención, liberación, liquidación y beneficio por volver a contratar.
ALTER TABLE pedidos ADD COLUMN pago_estado TEXT;            -- NULL | pendiente | aprobado | reembolsado
ALTER TABLE pedidos ADD COLUMN pago_pref TEXT;
ALTER TABLE pedidos ADD COLUMN pago_id TEXT;
ALTER TABLE pedidos ADD COLUMN monto_cobrar INTEGER;        -- precio acordado menos el descuento
ALTER TABLE pedidos ADD COLUMN monto_pagado INTEGER;
ALTER TABLE pedidos ADD COLUMN descuento INTEGER NOT NULL DEFAULT 0;
ALTER TABLE pedidos ADD COLUMN pagado_en TIMESTAMPTZ;
ALTER TABLE pedidos ADD COLUMN cliente_nombre TEXT;
ALTER TABLE pedidos ADD COLUMN cliente_email TEXT;
ALTER TABLE pedidos ADD COLUMN cliente_tel TEXT;
ALTER TABLE pedidos ADD COLUMN terminado_en TIMESTAMPTZ;
ALTER TABLE pedidos ADD COLUMN conforme_en TIMESTAMPTZ;
ALTER TABLE pedidos ADD COLUMN reclamo_en TIMESTAMPTZ;
ALTER TABLE pedidos ADD COLUMN liberado_en TIMESTAMPTZ;
ALTER TABLE pedidos ADD COLUMN liberado_por TEXT;            -- cliente | automatico | central
ALTER TABLE pedidos ADD COLUMN comision_pct NUMERIC;
ALTER TABLE pedidos ADD COLUMN a_pagar_pro INTEGER;
ALTER TABLE pedidos ADD COLUMN liquidado_en TIMESTAMPTZ;
ALTER TABLE pedidos ADD COLUMN liquidacion_ref TEXT;
ALTER TABLE pedidos ADD COLUMN reembolso INTEGER;
ALTER TABLE pedidos ADD COLUMN reembolsado_en TIMESTAMPTZ;
CREATE INDEX pedidos_pago ON pedidos (pago_estado, liberado_en, liquidado_en);

ALTER TABLE profesionales ADD COLUMN cobro_alias TEXT;      -- alias, CBU o CVU
ALTER TABLE profesionales ADD COLUMN cobro_titular TEXT;

CREATE TABLE beneficios (
  id SERIAL PRIMARY KEY,
  pro_id INTEGER NOT NULL REFERENCES profesionales(id) ON DELETE CASCADE,
  email TEXT,
  tel TEXT,
  pedido_origen INTEGER REFERENCES pedidos(id) ON DELETE SET NULL,
  pct INTEGER NOT NULL DEFAULT 10,
  vence TIMESTAMPTZ NOT NULL,
  usado_en INTEGER REFERENCES pedidos(id) ON DELETE SET NULL,
  creado TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX beneficios_pro ON beneficios (pro_id, vence);
