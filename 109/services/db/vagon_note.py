import sys
import psycopg2
from psycopg2 import sql

from config_d import DB_CONFIG

def get_vagon_info(vag_number):
    try:
        # Проверяем, что номер вагона — это число
        vag_number = int(vag_number)
    except ValueError:
        print("Ошибка: Номер вагона должен быть целым числом из 8 цифр.", file=sys.stderr)
        sys.exit(1)

    try:
        # Создаем соединение с базой данных
        conn = psycopg2.connect(**DB_CONFIG)
        cursor = conn.cursor()

        # Формируем UNION ALL запрос для всех 50 таблиц
        query_parts = []
        for i in range(1, 51):
            table_name = f"nom_vag_{i}"
            query_parts.append(
                sql.SQL("SELECT nom_vag, id_vag_type FROM vector_dict.{} WHERE nom_vag = {}")
                .format(sql.Identifier(table_name), sql.Literal(vag_number))
            )
        
        union_query = sql.SQL("\nUNION ALL\n").join(query_parts)

        full_query = sql.SQL("""
        WITH all_vagons AS (
            {union_query}
        )
        SELECT 
            v.nom_vag,
            CASE 
                WHEN vt.solid_bottom THEN 'Глуходонный'
                ELSE 'С люками'
            END
        FROM 
            all_vagons v
        JOIN 
            vector_dict.sp_vag_type vt ON v.id_vag_type = vt.id_vag_type;
        """).format(union_query=union_query)

        cursor.execute(full_query)
        result = cursor.fetchone()

        if result:
            # Выводим результат в стандартный вывод (stdout)
            print(f"✅ Результат поиска:\n")
            print(f"Номер вагона: *{result[0]}*")
            print(f"Тип вагона: *{result[1]}*")
        else:
            print(f"❌ Вагон с номером *{vag_number}* не найден в базе данных.")

    except Exception as e:
        print(f"Произошла ошибка при выполнении запроса: {e}", file=sys.stderr)
        sys.exit(1)
    finally:
        if 'cursor' in locals():
            cursor.close()
        if 'conn' in locals():
            conn.close()

if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("Ошибка: Не передан номер вагона.", file=sys.stderr)
        sys.exit(1)
    
    # Получаем номер вагона из аргументов командной строки
    vagon_number_arg = sys.argv[1]
    get_vagon_info(vagon_number_arg)