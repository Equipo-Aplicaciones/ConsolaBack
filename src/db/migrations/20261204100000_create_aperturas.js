// Aperturas de locales: una apertura reúne la lista de ítems que hay que cumplir para abrir un local
// (nuevo, o uno existente que se vuelve a abrir). Cada ítem tiene un check de completado, un
// responsable (usuario del sistema o persona externa identificada solo por su correo) y,
// opcionalmente, una fecha límite.
export async function up(knex) {
  await knex.schema.createTable("aperturas", (table) => {
    table.bigIncrements("id").primary();

    // Nombre de la apertura: el del local nuevo o el del local existente
    table.string("nombre", 200).notNullable();

    // Local existente al que se vincula (null mientras el local nuevo aún no se registra)
    table.integer("connection_id")
      .references("id")
      .inTable("connections")
      .onUpdate("CASCADE")
      .onDelete("SET NULL");

    table.integer("empresa_id")
      .references("id")
      .inTable("empresas")
      .onUpdate("CASCADE")
      .onDelete("SET NULL");

    table.string("formato", 20);

    // null = Pendiente
    table.date("fecha_apertura");

    // EN_PREPARACION | ABIERTA | CANCELADA
    table.string("estado", 20).notNullable().defaultTo("EN_PREPARACION");

    table.text("notas");

    table.integer("creado_por")
      .references("id")
      .inTable("users")
      .onUpdate("CASCADE")
      .onDelete("SET NULL");

    table.timestamp("created_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.timestamp("updated_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());

    table.index("estado");
    table.index("connection_id");
  });

  await knex.schema.createTable("apertura_items", (table) => {
    table.bigIncrements("id").primary();

    table.bigInteger("apertura_id")
      .notNullable()
      .references("id")
      .inTable("aperturas")
      .onUpdate("CASCADE")
      .onDelete("CASCADE");

    // Identifica el ítem de la plantilla (null en los ítems agregados a mano)
    table.string("clave", 40);

    table.string("grupo", 60);
    table.string("titulo", 200).notNullable();
    table.text("descripcion");
    table.integer("orden").notNullable().defaultTo(0);

    table.boolean("completado").notNullable().defaultTo(false);
    table.timestamp("completado_at", { useTz: true });

    table.integer("completado_por")
      .references("id")
      .inTable("users")
      .onUpdate("CASCADE")
      .onDelete("SET NULL");

    // Se marcó solo porque los datos del local existente ya lo cumplían
    table.boolean("detectado").notNullable().defaultTo(false);

    // Responsable: un usuario del sistema o, si no tiene usuario, nombre y correo externos
    table.integer("asignado_a")
      .references("id")
      .inTable("users")
      .onUpdate("CASCADE")
      .onDelete("SET NULL");

    table.string("asignado_externo_nombre", 120);
    table.string("asignado_externo_email", 200);

    table.date("fecha_limite");

    // Último correo de notificación enviado al responsable
    table.timestamp("notificado_at", { useTz: true });

    table.timestamp("created_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.timestamp("updated_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());

    table.index("apertura_id");
    table.index("asignado_a");
  });
}

export async function down(knex) {
  await knex.schema.dropTableIfExists("apertura_items");
  await knex.schema.dropTableIfExists("aperturas");
}
