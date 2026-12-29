-- Profesionales a los que Central les mandó un pedido a mano, aunque no sea de su rubro ni de su zona.
CREATE TABLE IF NOT EXISTS invitaciones (
  pedido_id INTEGER NOT NULL REFERENCES pedidos(id) ON DELETE CASCADE,
  pro_id INTEGER NOT NULL REFERENCES profesionales(id) ON DELETE CASCADE,
  creado TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (pedido_id, pro_id)
);
CREATE INDEX IF NOT EXISTS invitaciones_pro ON invitaciones (pro_id);
