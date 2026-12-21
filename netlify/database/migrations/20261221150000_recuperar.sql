-- Recuperación de contraseña de profesionales: el pedido queda en el panel y Central envía un link de un solo uso.
ALTER TABLE profesionales ADD COLUMN reset_pedido TIMESTAMPTZ;
ALTER TABLE profesionales ADD COLUMN reset_hash TEXT;
ALTER TABLE profesionales ADD COLUMN reset_vence TIMESTAMPTZ;
