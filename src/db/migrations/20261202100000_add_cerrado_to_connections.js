// cerrado: el local cerró definitivamente. Un local cerrado no aparece en ningún listado de la
// plataforma ni participa en procesos; sus datos históricos se conservan (a diferencia de
// eliminarlo). Al cerrarlo también se desactiva (activo = false).
export async function up(knex) {
  await knex.schema.alterTable("connections", (table) => {
    table.boolean("cerrado").notNullable().defaultTo(false);
    table.timestamp("cerrado_at", { useTz: true });
    table.integer("cerrado_por")
      .references("id")
      .inTable("users")
      .onUpdate("CASCADE")
      .onDelete("SET NULL");

    table.index("cerrado");
  });
}

export async function down(knex) {
  await knex.schema.alterTable("connections", (table) => {
    table.dropIndex("cerrado");
    table.dropColumn("cerrado_por");
    table.dropColumn("cerrado_at");
    table.dropColumn("cerrado");
  });
}
