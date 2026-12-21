-- Fecha en que el profesional desistió de un trabajo (cuenta para ser "destacado").
ALTER TABLE ofertas ADD COLUMN retirada_en TIMESTAMPTZ;
UPDATE ofertas SET retirada_en = creado WHERE retirada AND retirada_en IS NULL;
