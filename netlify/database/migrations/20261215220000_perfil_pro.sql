-- Rubros que el profesional sumó desde "Mi perfil" y esperan aprobación de Central.
ALTER TABLE profesionales ADD COLUMN rubros_pend JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE profesionales ADD COLUMN grupos_pend JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE profesionales ADD COLUMN cambios TIMESTAMPTZ;
