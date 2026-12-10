// Imagen de respaldo (opcional) de un ítem de apertura cumplido: por ejemplo, la foto de la instalación
// terminada. Un ítem tiene como máximo una imagen. Va en su propia tabla para que listar los ítems no
// cargue los bytes de las imágenes.
export async function up(knex) {
  await knex.schema.createTable("apertura_item_respaldos", (table) => {
    table.bigInteger("item_id")
      .primary()
      .references("id")
      .inTable("apertura_items")
      .onUpdate("CASCADE")
      .onDelete("CASCADE");

    table.string("nombre_archivo", 255).notNullable();
    table.string("tipo", 50).notNullable();
    table.integer("tamano").notNullable();
    table.binary("contenido").notNullable();

    table.integer("subido_por")
      .references("id")
      .inTable("users")
      .onUpdate("CASCADE")
      .onDelete("SET NULL");

    table.timestamp("created_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());
  });
}

export async function down(knex) {
  await knex.schema.dropTableIfExists("apertura_item_respaldos");
}
