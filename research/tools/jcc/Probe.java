import java.sql.*;
import java.util.*;

public class Probe {
  public static void main(String[] a) throws Exception {
    String url = a[0];
    Properties p = new Properties();
    p.put("user", System.getProperty("u", "db2inst1"));
    p.put("password", System.getProperty("pw", "password"));
    p.put("traceLevel", "-1");
    p.put("traceFile", System.getProperty("trace", "/tmp/jcc-work/trace.txt"));
    p.put("traceFileAppend", "false");
    for (String kv : System.getProperty("extra", "").split(";")) {
      if (kv.contains("=")) { String[] x = kv.split("=", 2); p.put(x[0], x[1]); }
    }
    String mode = System.getProperty("mode", "full");
    try (Connection c = DriverManager.getConnection(url, p)) {
      DatabaseMetaData md = c.getMetaData();
      System.out.println("product=" + md.getDatabaseProductName() + " ver=" + md.getDatabaseProductVersion());
      if (mode.equals("connect")) return;
      c.setAutoCommit(false);
      try (Statement s = c.createStatement()) {
        try { s.execute("DROP TABLE PROBE_T"); } catch (SQLException e) { System.out.println("drop: " + e.getErrorCode()); }
        s.execute("CREATE TABLE PROBE_T (I INT, S SMALLINT, B BIGINT, D DECIMAL(9,2), R REAL, F DOUBLE, C CHAR(5), V VARCHAR(20), DT DATE, TM TIME, TS TIMESTAMP, BL BLOB(1K), CL CLOB(1K))");
        c.commit();
      }
      try (PreparedStatement ps = c.prepareStatement("INSERT INTO PROBE_T VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")) {
        ps.setInt(1, 42); ps.setShort(2, (short)-7); ps.setLong(3, 1234567890123L);
        ps.setBigDecimal(4, new java.math.BigDecimal("1234.56")); ps.setFloat(5, 1.5f); ps.setDouble(6, -2.25);
        ps.setString(7, "abc"); ps.setString(8, "héllo"); ps.setDate(9, java.sql.Date.valueOf("2024-02-29"));
        ps.setTime(10, java.sql.Time.valueOf("13:14:15")); ps.setTimestamp(11, java.sql.Timestamp.valueOf("2024-02-29 13:14:15.123456"));
        ps.setBytes(12, new byte[]{1,2,3}); ps.setString(13, "clob text");
        System.out.println("insert=" + ps.executeUpdate());
      }
      c.commit();
      try (Statement s = c.createStatement(); ResultSet rs = s.executeQuery("SELECT * FROM PROBE_T")) {
        ResultSetMetaData m = rs.getMetaData();
        while (rs.next()) for (int i = 1; i <= m.getColumnCount(); i++) System.out.println(m.getColumnName(i) + " " + m.getColumnTypeName(i) + " = " + rs.getString(i));
      }
      try (Statement s = c.createStatement()) { s.executeQuery("SELECT * FROM NO_SUCH_TABLE"); }
      catch (SQLException e) { System.out.println("error: " + e.getErrorCode() + " " + e.getSQLState() + " " + e.getMessage()); }
      c.rollback();
    } catch (SQLException e) {
      System.out.println("FAIL: " + e.getErrorCode() + " " + e.getSQLState() + " " + e.getMessage());
      for (SQLException n = e.getNextException(); n != null; n = n.getNextException()) System.out.println("  next: " + n.getMessage());
    }
  }
}
