package org.tacholab.app;
import org.tacholab.app.BleActivity;
import java.util.*;
public class BleLogicTest {
  static int f=0; static void ck(String n, Object g, Object w){ boolean ok=Objects.equals(g,w); if(!ok)f++; System.out.println((ok?"PASS ":"FAIL ")+n+(ok?"":"  got="+g+" want="+w)); }
  public static void main(String[] a) throws Exception {
    UUID std=UUID.fromString("00002a24-0000-1000-8000-00805f9b34fb");
    UUID vendor=UUID.fromString("29d3a479-1592-47df-80a4-afa742d369bb");
    UUID fake=UUID.fromString("00002a24-1592-47df-80a4-afa742d369bb");
    ck("SIG short uuid", BleActivity.shortUuid(std), "2a24");
    ck("vendor uuid is not SIG", BleActivity.shortUuid(vendor), null);
    ck("lookalike with 2a24 prefix is not SIG", BleActivity.shortUuid(fake), null);
    ck("model label", BleActivity.stdInfo(std)[0], "Модель");
    // masking without running the Android constructor
    java.lang.reflect.Field uf=sun.misc.Unsafe.class.getDeclaredField("theUnsafe"); uf.setAccessible(true);
    BleActivity b=(BleActivity)((sun.misc.Unsafe)uf.get(null)).allocateInstance(BleActivity.class);
    java.lang.reflect.Field sf=BleActivity.class.getDeclaredField("secrets"); sf.setAccessible(true); sf.set(b,new LinkedHashSet<String>());
    b.address="00:11:22:33:44:55"; b.addSecret("SE5000-1234567890"); b.addSecret("Stoneridge");
    String log="Устройство: SE5000-1234567890 / 00:11:22:33:44:55\n  Производитель (2a29): Stoneridge";
    String m=b.masked(log);
    ck("MAC masked", m.contains("00:11:22:XX:XX:XX") && !m.contains("33:44:55"), true);
    ck("serial digits masked, model kept", m.contains("SE5000-<скрыто>"), true);
    b.addSecret("SE5000-0000000000");
    String zero="00000000-0000-0000-0000-000000000000";
    ck("all-zero runs are not masked (UUID placeholder intact)", b.masked(zero), zero);
    System.out.println(m); System.out.println(f==0?"RESULT: all passed":"RESULT: "+f+" failed");
  }
}
