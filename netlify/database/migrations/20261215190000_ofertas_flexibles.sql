-- El profesional puede consultar sin pasar valor todavía, y cambiar su valor antes de que el cliente elija.
ALTER TABLE ofertas ALTER COLUMN monto DROP NOT NULL;
ALTER TABLE ofertas ADD COLUMN actualizado TIMESTAMPTZ NOT NULL DEFAULT NOW();
