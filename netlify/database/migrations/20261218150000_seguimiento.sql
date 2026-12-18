-- Mensajes entre el cliente y Central de Servicios, y profesionales que desisten de un trabajo.
ALTER TABLE ofertas ADD COLUMN retirada BOOLEAN NOT NULL DEFAULT FALSE;
CREATE TABLE soporte (
  id SERIAL PRIMARY KEY,
  pedido_id INTEGER NOT NULL REFERENCES pedidos(id) ON DELETE CASCADE,
  autor TEXT NOT NULL CHECK (autor IN ('cli', 'adm')),
  motivo TEXT,
  texto TEXT NOT NULL,
  creado TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX soporte_pedido ON soporte (pedido_id, id);
